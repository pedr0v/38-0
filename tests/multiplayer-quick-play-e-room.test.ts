// The Bundesliga lobby "Jogar agora" opens on revision E (v8-bundesliga-positions), from the room
// the queue stores to the result rows of its humans.
//
// The allocation itself (the policy row, the word of the insert, who may take a seat) is proved in
// tests/multiplayer-room-behavior.test.ts ('"Jogar agora": the Bundesliga lobby on E'), on the
// database in supabase/tests/quick-play-catalog-admission.sql and tests/deno/quickPlayCatalogAdmissionDb.ts.
// Here the room is the row those leave behind: admitted on E by the queue, pinned on E with the
// digest of its object at the kickoff. Nothing below installs E by hand in a draft: the client
// reads the revision from the room as the app does (multiplayerRoomCatalogRevision), the server
// reads the immutable object this tree exports for E, and every module is the one multiplayer-room
// runs (the confirm check, the auto drafts, the round shell, the result rows).
import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { startDraftFlow } from '../src/gameFlow'
import type { GameConfig } from '../src/screens/Home'
import { eligibleSlotsFor, isDraftDone, pickPlayer, type DraftState } from '../src/engine/draft'
import { xiFromDraft } from '../src/engine/dailyReplay'
import { deriveMultiplayerDraftSeed, type MultiplayerLiveState, type MultiplayerPlayer, type MultiplayerRoom } from '../src/multiplayer'
import { multiplayerRoomCatalogRevision, MULTIPLAYER_CATALOG_CAPABILITIES, type MultiplayerSnapshot } from '../src/multiplayerCatalog'
import type { MultiplayerDraftTraceOp } from '../src/multiplayerDraft'
import { nextMultiplayerRoundAvailable } from '../src/multiplayerLive'
import { catalogPoolRef, roomCatalogPoolRef } from '../supabase/functions/_shared/catalogReplayPool'
import { BUNDESLIGA_POSITIONS_CATALOG_REVISION as E, LEGACY_CATALOG_REVISION as A } from '../supabase/functions/_shared/catalogRevision'
import * as engineBundle from '../supabase/functions/_shared/engineBundle.mjs'
import { buildAutoDraftsWithStarsFallback, cleanAutoDrafts, readReplayPoolFile, type RoomReplayPool } from '../supabase/functions/_shared/multiplayerAutoDrafts'
import { checkConfirmDraft, type ConfirmDraftEngine } from '../supabase/functions/_shared/multiplayerConfirmDraft'
import { simulateLiveRound, type LiveRoundEngine } from '../supabase/functions/_shared/multiplayerLiveRound'
import { QUICK_PLAY_ROTATION, QUICK_PLAY_SLOT_MS, quickPlayRoomCompetition, quickPlaySettings, quickPlaySlot } from '../supabase/functions/_shared/multiplayerQuickPlay'
import { readableCatalogRevisions } from '../supabase/functions/_shared/multiplayerQuickPlayAdmission'
import { buildMultiplayerResultRows } from '../supabase/functions/_shared/multiplayerResultRows'
import { multiplayerCompetitionConfig } from '../supabase/functions/_shared/multiplayerRoomCreate'
import { isQueueRoom } from '../supabase/functions/_shared/multiplayerRoomSession'
import { roomPoolFile } from './mpRoomPools'
import { SEASON_7_DAY } from './season7'

type Row = Record<string, unknown>

const GROUP = 'multi-bundesliga'
const ROOM_ID = '88888888-8888-4888-8888-888888888888'
const BAYERN = '2008-bayern-munich'
const seatId = (slot: number) => `00000000-0000-4000-8000-${String(slot).padStart(12, '0')}`
const accountId = (slot: number) => `22222222-2222-4222-8222-${String(slot).padStart(12, '0')}`
const HUMANS = [{ slot: 1, name: 'Grátis' }, { slot: 2, name: 'Membro' }, { slot: 3, name: 'Patrono' }]
// The generic defender of catalog A: centre-back and both full-backs, in any order.
const genericBack = (pos: readonly string[]) => pos.length === 3 && ['ZAG', 'LE', 'LD'].every((slot) => pos.includes(slot))
// The room seed that deals Bayern 2007/08 to seat 1 first, on each pool (tests/bundesliga-effective-positions.test.ts).
const SEED = { [E]: 15, [A]: 13 } as const

/** A moment of season 7 in the Bundesliga slot of the rotation. */
function bundesligaMoment(): number {
  const first = Math.ceil(Date.parse(SEASON_7_DAY) / QUICK_PLAY_SLOT_MS) * QUICK_PLAY_SLOT_MS
  for (let slot = 0; slot < QUICK_PLAY_ROTATION.length; slot++) {
    const at = first + slot * QUICK_PLAY_SLOT_MS + 60_000
    if (quickPlaySlot(at).competition === 'bundesliga') return at
  }
  throw new Error('no slot plays the Bundesliga')
}

/**
 * The room of the queue once its draft started: the row the insert trigger stored (the admission
 * of the lobby, never the word) with the pin and the digest the kickoff wrote. `revision` A is the
 * same lobby born with the policy off.
 */
function queueRoom(revision: typeof E | typeof A, poolHash: string): Row {
  const at = bundesligaMoment()
  const slot = quickPlaySlot(at, 8)
  const opened = new Date(at).toISOString()
  return {
    id: ROOM_ID, code: 'QUEUEE', visibility: 'public', competition: slot.competition, ...multiplayerCompetitionConfig(slot.competition),
    capacity: slot.capacity, status: 'drafting', seed: SEED[revision], engine_version: 8, host_player_id: seatId(1), current_round: 0, live_state: null,
    created_at: opened, updated_at: opened, started_at: new Date(at + 5 * 60_000).toISOString(), replay_pool_hash: poolHash,
    settings: { ...(revision === E ? { catalogAdmission: E } : {}), catalogRevision: revision, quickPlay: quickPlaySettings(slot), roundSpeed: 'fast' },
  }
}

/** The room as the app gets it in a snapshot (shapeSnapshot of multiplayer-room): the pin as `catalogRevision`. */
function snapshotRoom(room: Row): MultiplayerSnapshot['room'] {
  const settings = { ...(room.settings as Row) }
  const catalogRevision = settings.catalogRevision as string
  delete settings.catalogRevision
  delete settings.catalogAdmission
  const view: Row = { ...room, settings, catalogRevision }
  delete view.replay_pool_hash
  return view as unknown as MultiplayerSnapshot['room']
}

/** The draft of one seat in the app: the offers it shows, the picks it sends, the XI it confirms. */
async function appDraft(room: Row, slot: number) {
  const view = snapshotRoom(room)
  const config: GameConfig = {
    league: 'bundesliga', mode: 'roundRobin', style: 'balanced', teamName: 'XI', encyclopedia: false, manager: false,
    formationId: '4-3-3', stars: false, engineVersion: 8,
    // What the app reads from the room, not a constant of this test.
    catalogRevision: multiplayerRoomCatalogRevision(view) ?? undefined,
    seed: deriveMultiplayerDraftSeed(Number(room.seed), slot),
  }
  let draft = (await startDraftFlow(config, false)).draft as DraftState
  const offers: { id: string; players: { name: string; pos: readonly string[] }[] }[] = []
  const ops: MultiplayerDraftTraceOp[] = []
  while (!isDraftDone(draft)) {
    offers.push({ id: draft.current.id, players: draft.current.players.map(({ name, pos }) => ({ name, pos })) })
    // The best player the offer has a slot for, as a hurried player picks.
    const option = draft.current.players
      .map((candidate, index) => ({ candidate, index, slots: eligibleSlotsFor(candidate, draft) }))
      .filter((entry) => entry.slots.length > 0)
      .sort((left, right) => right.candidate.overall - left.candidate.overall || left.index - right.index)[0]
    if (!option) throw new Error(`slot ${slot}: an offer with no eligible player`)
    ops.push(['p', option.index, option.slots[0]])
    draft = pickPlayer(draft, option.candidate, option.slots[0])
  }
  return { config, offers, ops, xi: xiFromDraft(draft) }
}

describe('the Bundesliga lobby "Jogar agora" opens on E, to the results', () => {
  let dir = ''
  let ePool: RoomReplayPool
  let aPool: RoomReplayPool
  const eRef = catalogPoolRef(GROUP, E)!

  beforeAll(async () => {
    // The immutable object of E, as the rollout uploads it and multiplayer-room downloads it.
    dir = mkdtempSync(join(tmpdir(), 'quick-play-e-room-'))
    execFileSync(process.execPath, ['scripts/build-engine-bundle.mjs', '--skip-engine', '--export-replay-pools', `--catalog-revision=${E}`, `--out-dir=${dir}`], { stdio: 'pipe' })
    ePool = (await readReplayPoolFile(readFileSync(join(dir, eRef.path), 'utf8'), GROUP, 8, true))!
    const kind = { competition: 'bundesliga', ...multiplayerCompetitionConfig('bundesliga'), capacity: 18 }
    aPool = (await readReplayPoolFile((await roomPoolFile(kind, 8)).body, GROUP, 8))!
  }, 240_000)
  afterAll(() => {
    if (dir) rmSync(dir, { recursive: true, force: true })
  })

  it('reads the object of the policy row: the digest of E, with no generic defender in any squad', () => {
    expect(ePool.contentHash).toBe(eRef.contentHash)
    expect(eRef.contentHash).toBe('106c6bc3fbf9ca26ee725cdf6950e2ed4c6dc16d862152f179d144904a46d080')
    const players = (pool: RoomReplayPool) => Object.values(pool.pools as Record<string, { players: { pos: string[] }[] }[]>).flat().flatMap((squad) => squad.players)
    expect(players(ePool).filter((player) => genericBack(player.pos))).toEqual([])
    // The lobby the queue opened until now (A) is where the report comes from.
    expect(players(aPool).filter((player) => genericBack(player.pos)).length).toBe(288)
  })

  it('is a room of the queue admitted and pinned on E, which the released app reads', () => {
    const room = queueRoom(E, eRef.contentHash)
    expect(isQueueRoom(room)).toBe(true)
    expect(quickPlayRoomCompetition(room)).toBe('bundesliga')
    expect(roomCatalogPoolRef(GROUP, (room.settings as Row).catalogRevision, room.replay_pool_hash)).toEqual(eRef)
    expect(multiplayerRoomCatalogRevision(snapshotRoom(room))).toBe(E)
    // What the seat claim of the database asks of the app (0264): this build lists E.
    expect(readableCatalogRevisions({ catalogRevisionProtocol: 1, catalogRevisionCapability: MULTIPLAYER_CATALOG_CAPABILITIES[0], catalogRevisionCapabilities: MULTIPLAYER_CATALOG_CAPABILITIES })).toContain(E)
  })

  it('offers Bayern 2007/08 without the generic defenders in the lobby on E, and with them in the same lobby on A', async () => {
    const onE = await appDraft(queueRoom(E, eRef.contentHash), 1)
    const onA = await appDraft(queueRoom(A, aPool.contentHash), 1)
    const defenders = (offer: (typeof onE.offers)[number]) => ['Lúcio', 'Daniel Van Buyten', 'Mats Hummels'].map((name) => offer.players.find((player) => player.name === name)?.pos)
    expect(onE.offers[0].id).toBe(BAYERN)
    expect(defenders(onE.offers[0])).toEqual([['ZAG'], ['ZAG'], undefined])
    expect(onA.offers[0].id).toBe(BAYERN)
    expect(defenders(onA.offers[0])).toEqual(Array(3).fill(['ZAG', 'LD', 'LE']))
    // Every offer of every human seat of the E lobby, to the last pick: no ZAG/LE/LD player.
    for (const { slot } of HUMANS) {
      const { offers } = await appDraft(queueRoom(E, eRef.contentHash), slot)
      expect(offers.length).toBeGreaterThanOrEqual(11)
      expect(offers.flatMap((offer) => offer.players).filter((player) => genericBack(player.pos)), `slot ${slot}`).toEqual([])
    }
    expect(onA.offers.flatMap((offer) => offer.players).some((player) => genericBack(player.pos))).toBe(true)
  })

  it('confirms each human draft by the replay on E, plays every round and writes verified results', async () => {
    const room = queueRoom(E, eRef.contentHash)
    const seats = Number(room.capacity)
    const humanRow = (slot: number, name: string): Row => ({
      id: seatId(slot), room_id: ROOM_ID, slot_number: slot, display_name: name, formation_id: '4-3-3', draft_status: 'drafting',
      is_cpu: false, is_member: slot > 1, picks_count: 0, average: null, xi: null, draft_ops: [], auth_user_id: accountId(slot),
    })
    // The kickoff: the CPU squads and the timeout XI of each human, from the object of E.
    const autoDrafts = cleanAutoDrafts(buildAutoDraftsWithStarsFallback(engineBundle, room, HUMANS.map(({ slot, name }) => humanRow(slot, name)), ePool, () => {
      throw new Error('a queue room has no stars mode')
    }))
    expect(autoDrafts.size).toBe(seats)

    // Each human drafts in the app and confirms; the server replays the trace on the pinned pool.
    const confirmed = new Map<number, Row[]>()
    for (const { slot, name } of HUMANS) {
      const draft = await appDraft(room, slot)
      const fallback = autoDrafts.get(slot)!.xi
      const check = checkConfirmDraft(engineBundle as unknown as ConfirmDraftEngine, room, humanRow(slot, name), { trace: draft.ops, xi: draft.xi, storedOps: draft.ops.slice(0, 3), savedXi: fallback }, false, ePool)
      expect(check.status, `slot ${slot}`).toBe('match')
      if (check.status !== 'match') throw new Error('unreachable')
      // The XI the server derived is the one the app drafted, not the timeout XI.
      expect(check.xi.map((entry) => entry.name)).toEqual(draft.xi.map((entry) => entry.name))
      expect(check.xi.map((entry) => entry.name)).not.toEqual((fallback as Row[]).map((entry) => entry.name))
      confirmed.set(slot, check.xi)
      // The same trace is no draft of this seat on A: the lobby could not have been played there.
      const onA = checkConfirmDraft(engineBundle as unknown as ConfirmDraftEngine, { ...room, replay_pool_hash: aPool.contentHash, settings: { ...(room.settings as Row), catalogRevision: A, catalogAdmission: undefined } }, humanRow(slot, name),
        { trace: draft.ops, xi: draft.xi, storedOps: [], savedXi: fallback }, false, aPool)
      expect(onA.status, `slot ${slot} on A`).toBe('mismatch')
    }

    const players: Row[] = Array.from({ length: seats }, (_, index) => index + 1).map((slot) => {
      const human = HUMANS.find((entry) => entry.slot === slot)
      const auto = autoDrafts.get(slot)!
      const xi = human ? confirmed.get(slot)! : auto.xi as Row[]
      return {
        id: seatId(slot), room_id: ROOM_ID, user_key: null, slot_number: slot,
        display_name: human?.name ?? String(auto.displayName ?? `CPU ${slot}`), draft_status: 'confirmed', picks_count: 11,
        average: Math.round(xi.reduce((sum, entry) => sum + Number(entry.overall), 0) / xi.length), xi,
        is_cpu: !human, is_member: (human?.slot ?? 0) > 1, auth_user_id: human ? accountId(slot) : null,
        confirmed_at: room.started_at, joined_at: room.created_at, last_seen_at: room.started_at,
      }
    })
    // No seat of the room, human or CPU, fields a player the pool lists as a generic defender.
    const generic = new Set(Object.values(aPool.pools as Record<string, { players: { name: string; pos: string[] }[] }[]>).flat()
      .flatMap((squad) => squad.players).filter((player) => genericBack(player.pos)).map((player) => player.name))
    const ePositions = new Map(Object.values(ePool.pools as Record<string, { players: { name: string; pos: string[] }[] }[]>).flat()
      .flatMap((squad) => squad.players).map((player) => [player.name, player.pos] as const))
    for (const player of players) {
      for (const entry of player.xi as Row[]) {
        expect(ePositions.has(String(entry.name)), `${entry.name} is a player of E`).toBe(true)
        expect(genericBack(ePositions.get(String(entry.name))!), String(entry.name)).toBe(false)
      }
    }
    expect(generic.size).toBeGreaterThan(0)

    // Every round, through the shell startLiveRound runs, to the champion of the league.
    let state: Row | null = null
    let round = 0
    const at = (): Row => ({ ...room, status: round === 0 ? 'ready' : 'live', current_round: round, live_state: state })
    for (; round < 100 && nextMultiplayerRoundAvailable(at() as unknown as MultiplayerRoom, players as unknown as MultiplayerPlayer[]); round++) {
      state = simulateLiveRound(engineBundle as unknown as LiveRoundEngine, at(), players, 'fast', round + 1)
    }
    expect(round).toBe(34)
    const live = state as unknown as MultiplayerLiveState
    expect(live.tournamentComplete).toBe(true)
    expect(live.table).toHaveLength(seats)
    const finished: Row = { ...room, status: 'finished', current_round: round, live_state: state }
    // The finished room is still the room the queue admitted on E.
    expect((finished.settings as Row).catalogRevision).toBe(E)
    expect(finished.replay_pool_hash).toBe(eRef.contentHash)

    const results = buildMultiplayerResultRows({ room: finished, players, liveState: state!, dailyAttemptByUser: new Map(), fallbackEngineVersion: 8, now: '2026-12-05T18:00:00.000Z' })!
    expect(results.competition).toBe('bundesliga')
    expect(results.rows).toHaveLength(HUMANS.length)
    for (const [index, row] of results.rows.entries()) {
      expect(row).toMatchObject({
        room_id: ROOM_ID, room_code: 'QUEUEE', competition: 'bundesliga', user_id: accountId(HUMANS[index].slot),
        engine_version: 8, server_verified: true, human_count: HUMANS.length, season_started_at: room.started_at, stars: false,
      })
    }
    expect(new Set(results.rows.map((row) => row.final_rank)).size).toBe(HUMANS.length)
  })
})
