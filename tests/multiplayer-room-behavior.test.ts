// Behaviour tests for the multiplayer-room router (issue #1, Phase 0).
//
// The router imports Deno-only modules, so vitest cannot import it. Each test runs the real
// supabase/functions/multiplayer-room/index.ts under `deno run` through
// tests/deno/multiplayer-room-harness.ts, with a fake Supabase API, and checks the responses, the
// `mp-request` log lines, the warnings and the API calls each request made. No network: modules
// come from the Deno cache, pinned by deno.lock, and the fake answers every Supabase call.
import { execFileSync, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { DENO_MODULE_FLAGS } from '../scripts/denoModules.mjs'

import { ACCEPTED_CLIENT_BUILD_IDS, CLIENT_BUILD_ID } from '../src/clientBuild'
import { getPool, loadPool } from '../src/data/squads'
import { eligibleSlotsFor, isDraftDone, pickPlayer, potPicksFor, rerollBudget, startDraft } from '../src/engine/draft'
import { ENGINE_FINGERPRINT } from '../src/engine/engineFingerprint.generated'
import { MULTIPLAYER_ROLLOUT_ENGINE_FINGERPRINTS } from '../src/engine/engineCompatibility'
import { ENGINE_VERSION, ENGINE_VERSION_STARTS_AT, PREVIOUS_ENGINE_VERSION, engineVersionAt } from '../src/engine/engineVersion'
import { FORMATIONS } from '../src/engine/formations'
import { mulberry32 } from '../src/engine/rng'
import { engineSkew, noteServerEngine, resetEngineSkew } from '../src/engineSkew'
import { MULTIPLAYER_ROOM_SIZES, MULTIPLAYER_TIMING, deriveMultiplayerDraftSeed, multiplayerCompetitionConfig, type MultiplayerCompetition } from '../src/multiplayer'
import type { MultiplayerDraftTraceOp } from '../src/multiplayerDraft'
import {
  LIVE_DRAFT_TIMING, LIVE_DRAFT_VERSION, advanceLiveDraft, applyLiveDraftAct, initialLiveDraftState, type LiveDraftCore, type LiveDraftHeavy,
} from '../src/multiplayerLiveDraft'
import {
  BUNDESLIGA_HISTORY_CATALOG_REVISION, BUNDESLIGA_POSITIONS_CATALOG_REVISION, LEGACY_CATALOG_REVISION, POSITION_CATALOG_REVISION, SUDAMERICANA_EXPANSION_CATALOG_REVISION,
} from '../supabase/functions/_shared/catalogRevision'
import { catalogPoolRef } from '../supabase/functions/_shared/catalogReplayPool'
import { POSITION_V8_DIGESTS } from '../supabase/functions/_shared/positionCatalogV8.generated'
import { multiplayerReplayPoolPath } from '../supabase/functions/_shared/multiplayerAutoDrafts'
import { multiplayerCreateLockedCompetitions, multiplayerSeasonStartMs } from '../supabase/functions/_shared/multiplayerCreateLock'
import { MULTIPLAYER_DRAFT_CONFIRM_GRACE_MS } from '../supabase/functions/_shared/multiplayerDraftDeadline'
import { MULTIPLAYER_DAILY_COMPETITIONS, isMultiplayerDailyWindowOpen, multiplayerDailyChallenge } from '../supabase/functions/_shared/multiplayerDaily'
import {
  QUICK_PLAY_CAPACITY,
  QUICK_PLAY_LOBBY_OPENING_MS,
  QUICK_PLAY_PATRON_SEATS,
  QUICK_PLAY_ROTATION,
  QUICK_PLAY_SLOT_MS,
  QUICK_PLAY_V1_COMPETITIONS,
  quickPlayMarkCompetition,
  quickPlaySlot,
  type QuickPlayCompetition,
} from '../supabase/functions/_shared/multiplayerQuickPlay'
import { QUICK_PLAY_LOBBY_CHAIN_STEPS, quickPlayLobbyCode } from '../supabase/functions/_shared/multiplayerQuickPlayLobbyCode'
import { SEASON_7_DAY, SEASON_7_EVE, SEASON_8_DAY } from './season7'
import { playDraftWithSwaps } from './draftSwapRun'

const root = process.cwd()
const harness = join(root, 'tests/deno/multiplayer-room-harness.ts')
const RESULT_MARKER = '@@multiplayer-room-harness@@'
// The router's remote modules are pinned by deno.lock, the same lockfile `npm run functions:check`
// uses. `--frozen` fails instead of updating it, and supabase-js comes from node_modules, not from
// esm.sh (scripts/denoModules.mjs).
const LOCK_FLAGS = DENO_MODULE_FLAGS
const RUN_FLAGS = ['--allow-env', '--allow-read', '--allow-import', ...LOCK_FLAGS, '--no-check']

type Row = Record<string, unknown>
type Scenario = {
  env?: Record<string, string>
  now?: string
  user?: Row | null
  tables?: Record<string, Row[]>
  rpc?: Record<string, { status?: number; body: unknown }>
  inserts?: Record<string, Row>
  updates?: Record<string, Row>
  failReads?: string[]
  // A request can carry the rows the fake holds from it on (`tables`) and its own moment (`now`).
  requests: { body: Row; auth?: boolean; now?: string; tables?: Record<string, Row[]> }[]
  filterTables?: boolean
  projectTables?: string[]
  storage?: Record<string, string>
  afterRpc?: Record<string, Record<string, Row[]>>
  // Unique indexes of a table, and rows another request committed while this run went on (the
  // harness's header says how they play together).
  unique?: Record<string, string[][]>
  racing?: Record<string, Row[]>
  // The first answers of an RPC, in order (then the one of `rpc`).
  rpcQueue?: Record<string, { status?: number; body: unknown; tables?: Record<string, Row[]> }[]>
  // The first POSTs to a table take these answers in order.
  postQueue?: Record<string, { status?: number; body: unknown; tables?: Record<string, Row[]> }[]>
}
type StepResult = { status: number; body: Row; logs: Row[]; warns: string[]; errors: string[]; calls: string[]; selects: string[]; rpcCalls: { name: string; args: Row | null }[]; writes: { method: string; table: string; body: Row | null }[] }

const denoAvailable = spawnSync('deno', ['--version'], { stdio: 'ignore' }).status === 0

// The scenario goes to the harness through stdin, not as an argument: one argument may have 128 KB
// on Linux, and a scenario with dozens of rooms is larger (the run then never starts, E2BIG).
// `importMap` swaps the import map of the run: a fixture that maps one module of the function to
// another file (a release gate set to B, another manifest), with the code of the repo unchanged.
function runDeno(scenario: Scenario, importMap?: string) {
  const flags = importMap ? RUN_FLAGS.map((flag, index) => RUN_FLAGS[index - 1] === '--import-map' ? importMap : flag) : RUN_FLAGS
  return spawnSync('deno', ['run', '--cached-only', ...flags, harness], {
    input: JSON.stringify(scenario),
    cwd: root,
    encoding: 'utf8',
    timeout: 60_000,
    // Keep the function's own environment out of the run.
    env: Object.fromEntries(['PATH', 'HOME', 'DENO_DIR', 'XDG_CACHE_HOME']
      .filter((name) => process.env[name])
      .map((name) => [name, process.env[name] as string])),
  })
}

function run(scenario: Scenario, options: { importMap?: string } = {}): StepResult[] {
  let result = runDeno(scenario, options.importMap)
  // First run on a machine whose Deno cache lacks the router's modules: fetch them once, checked
  // against deno.lock (the same modules `npm run functions:check` downloads), then run offline again.
  if (result.status !== 0 && /cache|cached-only/i.test(result.stderr)) {
    const cache = spawnSync('deno', ['cache', '--allow-import', ...LOCK_FLAGS, harness], { cwd: root, encoding: 'utf8', timeout: 120_000 })
    if (cache.status !== 0) {
      throw new Error([
        'deno cache failed for the multiplayer-room harness with --lock deno.lock --frozen.',
        'Either the network is needed once to fetch the pinned modules, or the router imports a module',
        'that deno.lock does not pin. Update the lockfile on purpose and review its diff:',
        '  deno cache --allow-import --lock deno.lock --frozen=false --import-map scripts/deno-import-map.json tests/deno/multiplayer-room-harness.ts',
        cache.stderr,
      ].join('\n'))
    }
    result = runDeno(scenario, options.importMap)
  }
  // A run that never started has no output at all: say why instead of failing on the missing text.
  if (result.error) throw new Error(`deno did not run the harness: ${result.error.message}`)
  const line = result.stdout.split('\n').find((entry) => entry.startsWith(RESULT_MARKER))
  if (!line) throw new Error(`harness failed (exit ${result.status}):\n${result.stderr}\n${result.stdout}`)
  return JSON.parse(line.slice(RESULT_MARKER.length)) as StepResult[]
}

const userId = '11111111-1111-4111-8111-111111111111'
const otherUserId = '22222222-2222-4222-8222-222222222222'
const roomId = '33333333-3333-4333-8333-333333333333'
const seatId = '44444444-4444-4444-8444-444444444444'
const targetId = '55555555-5555-4555-8555-555555555555'
const email = 'fulano@example.com'
const seatToken = 'seat-token-5f2c9a1e-secret'
const chatText = 'mensagem privada do chat 123'
const roomCode = 'QWERTY'
const user = { id: userId, email, is_anonymous: false }
const room = () => ({
  id: roomId,
  code: roomCode,
  status: 'lobby',
  engine_version: ENGINE_VERSION,
  competition: 'worldcup',
  settings: {},
  players: [
    { id: seatId, room_id: roomId, auth_user_id: userId, is_cpu: false, guest_token: seatToken, draft_status: 'pending', slot_number: 1 },
    { id: targetId, room_id: roomId, auth_user_id: otherUserId, is_cpu: false, draft_status: 'pending', slot_number: 2 },
  ],
})

const playerProfile = { body: { action: 'player_profile', code: roomCode, target_player_id: targetId, clientBuildId: CLIENT_BUILD_ID }, auth: true }
// enter_daily runs the awards before the Brasília window check, so they show whatever the hour.
const enterDaily = { body: { action: 'enter_daily', clientBuildId: CLIENT_BUILD_ID }, auth: true }
const awardCalls = (step: StepResult) => step.calls.filter((call) => call.startsWith('POST /rest/v1/rpc/award_'))

// The `functions` job of CI sets REQUIRE_DENO: there, a missing Deno fails instead of skipping.
it.runIf(process.env.REQUIRE_DENO === '1')('has Deno where the job says it must', () => {
  expect(denoAvailable).toBe(true)
})

describe.skipIf(!denoAvailable)('multiplayer-room router (Deno)', () => {
  it('runs no award RPC on player_profile or enter_daily while MP_AWARDS_ON_REQUEST is off', () => {
    for (const env of [{}, { MP_AWARDS_ON_REQUEST: 'off' }] as Record<string, string>[]) {
      const [profile, daily] = run({ env, user, tables: { multiplayer_rooms: [room()] }, requests: [playerProfile, enterDaily] })
      expect(profile.body).toMatchObject({ ok: true })
      expect(awardCalls(profile), JSON.stringify(env)).toEqual([])
      expect(awardCalls(daily), JSON.stringify(env)).toEqual([])
    }
  })

  it('restores the request-path award RPCs when MP_AWARDS_ON_REQUEST is on', () => {
    const [profile, daily] = run({ env: { MP_AWARDS_ON_REQUEST: 'on' }, user, tables: { multiplayer_rooms: [room()] }, requests: [playerProfile, enterDaily] })
    expect(profile.body).toMatchObject({ ok: true })
    expect(awardCalls(profile).sort()).toEqual([
      'POST /rest/v1/rpc/award_multiplayer_arena_season_rewards',
      'POST /rest/v1/rpc/award_multiplayer_daily_arena_champions',
      'POST /rest/v1/rpc/award_multiplayer_season_rewards',
    ])
    expect(awardCalls(daily)).toEqual([
      'POST /rest/v1/rpc/award_multiplayer_daily_arena_champions',
      'POST /rest/v1/rpc/award_multiplayer_arena_season_rewards',
    ])
  })

  it('serves the room player collection to seated and legacy spectator clients with the origin of each winning medal', () => {
    const silver = {
      id: 'goals-silver', medal_key: 'milestone_goals_silver', season_key: 'season-milestones',
      final_rank: null, awarded_at: '2026-11-30T12:00:00Z', equipped: true,
    }
    const historical = {
      id: 'wins-gold', medal_key: 'milestone_wins_gold', season_key: 'career-milestones',
      final_rank: null, awarded_at: '2026-11-29T12:00:00Z', equipped: false,
    }
    const medals = [{ ...silver, source_season_number: 7 }, { ...historical, source_season_number: null }]
    const roomWithPlayers = room()
    const seated = { ...playerProfile.body, playerId: seatId, playerToken: seatToken }
    const [player, spectator, outOfRoom, invalidSeat] = run({
      user, filterTables: true,
      tables: {
        multiplayer_rooms: [roomWithPlayers],
        multiplayer_players: roomWithPlayers.players,
        multiplayer_medal_awards: [
          { ...silver, user_id: otherUserId, id: 'goals-bronze', medal_key: 'milestone_goals_bronze', awarded_at: '2026-12-22T12:00:00Z', source_season_number: 8 },
          ...medals.map((award) => ({ ...award, user_id: otherUserId })),
        ],
        multiplayer_medal_loadouts: [{ user_id: otherUserId, award_id: silver.id, frame_key: 'medal' }],
        // The player earned Silver at 750, below the recalibrated 900-goal target.
        multiplayer_season_milestones: [{ user_id: otherUserId, season_number: 7, goals: 750 }],
      },
      rpc: { multiplayer_room_player_medals: { body: medals } },
      requests: [
        { body: seated, auth: true },
        { body: { ...playerProfile.body, clientBuildId: '2020-01-01.1' } },
        { body: { ...playerProfile.body, target_player_id: otherUserId } },
        { body: { ...seated, playerToken: 'wrong-token' }, auth: true },
      ],
    })
    for (const step of [player, spectator]) {
      expect(step.status).toBe(200)
      expect(step.body).toMatchObject({ ok: true, profile: { medals } })
      expect((step.body.profile as { medals: Row[] }).medals).toEqual(medals)
      expect(step.rpcCalls).toContainEqual({ name: 'multiplayer_room_player_medals', args: { p_user_id: otherUserId } })
      expect(step.selects).not.toContainEqual(expect.stringMatching(/^multiplayer_season_milestones:/))
      expect(step.writes).toEqual([])
    }
    expect(outOfRoom.body).toMatchObject({ ok: false, error: 'player-not-found' })
    expect(invalidSeat.body).toMatchObject({ ok: false, error: 'player-not-found' })
    for (const refused of [outOfRoom, invalidSeat]) {
      expect(refused.rpcCalls.map(({ name }) => name)).not.toContain('multiplayer_room_player_medals')
    }
  })

  it('serves weekend_status from the isolate cache until enter_weekend clears it', () => {
    const status = { body: { action: 'weekend_status' } }
    const steps = run({
      user,
      rpc: { enter_weekend_league: { body: { watchCode: 'WATCH1' } } },
      requests: [
        status,
        status,
        { body: { action: 'enter_weekend', clientBuildId: CLIENT_BUILD_ID, liveDraft: 1, weekendGroups: 1, weekendRotation: 1 }, auth: true },
        status,
      ],
    })
    expect(steps.map((step) => step.body.ok)).toEqual([true, true, true, true])
    expect(steps[0].logs[0]).toMatchObject({ action: 'weekend_status', sql: 1 })
    expect(steps[1].logs[0]).toMatchObject({ action: 'weekend_status', sql: 0 })
    expect(steps[1].calls).toEqual([])
    expect(steps[2].body).toMatchObject({ weekendWatchCode: 'WATCH1' })
    expect(steps[3].logs[0]).toMatchObject({ action: 'weekend_status', sql: 1 })
  })

  it('rejects a build outside the allow-list on gated actions and stamps the list it accepts', () => {
    const stale = '2020-01-01.1'
    const steps = run({
      user,
      tables: { multiplayer_rooms: [room()] },
      requests: [
        { body: { action: 'join_room', code: roomCode, clientBuildId: stale }, auth: true },
        { body: { action: 'live_draft_act', code: roomCode, playerId: seatId, playerToken: seatToken, clientBuildId: stale }, auth: true },
        { body: { action: 'create_room' }, auth: true },
        { body: { action: 'list_chat', code: roomCode, clientBuildId: stale } },
      ],
    })
    for (const step of steps.slice(0, 3)) {
      expect(step.status).toBe(409)
      expect(step.body).toMatchObject({ ok: false, error: 'client-build-stale' })
      expect(step.logs[0]).toMatchObject({ error: 'client-build-stale', buildAccepted: false, sql: 0 })
    }
    // The 409 warning follows the mp-request rules: no player id, token, room code or user id.
    for (const step of steps.slice(0, 3)) {
      expect(step.warns).toHaveLength(1)
      const warn = step.warns[0]
      expect(warn).toContain('client build rejected')
      expect(warn).not.toContain('playerId')
      expect(warn).not.toContain('"code"')
      for (const secret of [seatId, seatToken, roomCode, roomId, userId, email]) expect(warn, secret).not.toContain(secret)
    }
    expect(JSON.parse(steps[1].warns[0].slice(steps[1].warns[0].indexOf('{')))).toEqual({
      error: 'client-build-stale',
      action: 'live_draft_act',
      expectedClientBuildId: CLIENT_BUILD_ID,
      receivedClientBuildId: stale,
    })
    // A missing build id is logged like the mp-request line does.
    expect(steps[2].warns[0]).toContain('"receivedClientBuildId":"missing"')
    // Read paths stay open to a stale tab.
    expect(steps[3].status).toBe(200)
    for (const step of steps) {
      expect(step.body.clientBuildId).toBe(CLIENT_BUILD_ID)
      expect(step.body.acceptedClientBuildIds).toEqual([...ACCEPTED_CLIENT_BUILD_IDS])
    }
  })

  describe('live draft catalog pin', () => {
    const poolHash = catalogPoolRef('multi-weekend', LEGACY_CATALOG_REVISION)!.contentHash
    const startsAt = Date.parse('2026-10-24T16:00:00Z')
    const core: LiveDraftCore = {
      v: LIVE_DRAFT_VERSION, rules: 3, startsAt,
      humans: [seatId, targetId].map((playerId, seat) => ({
        playerId, seat, displayName: `Fixture seat ${seat + 1}`,
        slots: ['GOL', 'LD', 'ZAG', 'ZAG', 'LE', 'VOL', 'VOL', 'MEI', 'PD', 'PE', 'CA'],
      })),
    }
    const heavy: LiveDraftHeavy = {
      fillers: {},
      deck: [{ id: 'fixture-squad', club: 'Fixture FC', year: 2000, players: [
        { i: 0, name: 'Fixture Keeper', overall: 80, pos: ['GOL'] },
        { i: 1, name: 'Fixture Forward', overall: 79, pos: ['CA'] },
      ] }],
    }
    const priority = advanceLiveDraft(core, initialLiveDraftState(core), heavy, startsAt).state
    const targetChose = applyLiveDraftAct(core, priority, targetId, [0, 1], startsAt + 1).state
    const raceAt = startsAt + LIVE_DRAFT_TIMING.chooseMs + LIVE_DRAFT_TIMING.revealMs
    const race = advanceLiveDraft(core, targetChose, heavy, raceAt).state

    function act(phase: 'priority' | 'race', hash: string | null) {
      const [step] = run({
        now: new Date(phase === 'priority' ? startsAt + 1 : raceAt + 1).toISOString(),
        user, filterTables: true, projectTables: ['multiplayer_rooms', 'multiplayer_live_drafts'],
        tables: {
          multiplayer_rooms: [{
            ...room(), competition: 'weekend', capacity: 16, status: 'drafting', engine_version: 8,
            started_at: new Date(startsAt - LIVE_DRAFT_TIMING.introMs).toISOString(),
            settings: { liveDraft: LIVE_DRAFT_VERSION, catalogRevision: LEGACY_CATALOG_REVISION },
            replay_pool_hash: hash,
          }],
          multiplayer_live_drafts: [{ room_id: roomId, core, heavy, state: phase === 'priority' ? priority : race, version: 4 }],
        },
        updates: { multiplayer_live_drafts: { room_id: roomId } },
        requests: [{ auth: true, body: {
          action: 'live_draft_act', code: roomCode, playerId: seatId, playerToken: seatToken,
          clientBuildId: CLIENT_BUILD_ID, round: 1,
          ...(phase === 'priority' ? { squadIndexes: [0, 1] } : { squadIndex: 1 }),
        } }],
      })
      return step
    }

    it.each([
      { phase: 'priority', result: 'chosen', state: { rounds: [expect.objectContaining({ lists: { [seatId]: [0, 1] } })] } },
      { phase: 'race', result: 'claimed', state: { picks: expect.arrayContaining([
        expect.objectContaining({ playerId: targetId, source: 'priority', squadIndex: 0 }),
        expect.objectContaining({ playerId: seatId, source: 'race', squadIndex: 1 }),
      ]) } },
    ] as const)('persists a $phase act for a valid pin', ({ phase, result, state }) => {
      const step = act(phase, poolHash)
      expect(step.body, `Handler error: ${String(step.body.error)}`).toMatchObject({
        ok: true, roomStatus: 'drafting', result, liveDraft: { version: 5 },
      })
      expect(step.status).toBe(200)
      expect(step.writes).toHaveLength(1)
      expect(step.writes[0]).toMatchObject({ method: 'PATCH', table: 'multiplayer_live_drafts', body: { state, version: 5 } })
      expect(step.selects).toEqual([
        expect.stringMatching(/^multiplayer_rooms:[^*]+$/),
        'multiplayer_live_drafts:room_id,version,core,state',
      ])
      expect(step.calls.filter((call) => call.startsWith('GET /rest/') || call.startsWith('GET /storage/'))).toEqual([
        'GET /rest/v1/multiplayer_rooms',
        'GET /rest/v1/multiplayer_live_drafts',
      ])
      const wire = JSON.stringify(step.body)
      expect(wire).not.toContain('replay_pool_hash')
      expect(wire).not.toContain(poolHash)
    })

    it.each([
      ['missing', null],
      ['mismatched', '0'.repeat(64)],
    ] as const)('refuses a %s hash before any mutation', (_label, hash) => {
      const step = act('priority', hash)
      expect(step.body).toMatchObject({ ok: false, error: 'catalog-pool-unavailable' })
      expect(step.warns).toContainEqual(expect.stringContaining('"reason":"hash-not-in-manifest"'))
      expect(step.writes).toEqual([])
      expect(step.rpcCalls).toEqual([])
    })
  })

  it('makes the client reach the same verdict as the server gate from a real response', () => {
    const [response] = run({ requests: [{ body: { action: 'weekend_status' } }] })
    try {
      resetEngineSkew()
      noteServerEngine(response.body.engineVersion, response.body.engineFingerprint, response.body.clientBuildId, response.body.acceptedClientBuildIds)
      // This build is in the server's list, so the server accepts it and the client agrees.
      expect(ACCEPTED_CLIENT_BUILD_IDS).toContain(CLIENT_BUILD_ID)
      expect(engineSkew()).not.toBe('client-build-stale')
    } finally {
      resetEngineSkew()
    }
  })

  it('logs one mp-request line per request with no token, JWT, e-mail, id, room code or chat text', () => {
    const steps = run({
      user,
      tables: { multiplayer_rooms: [room()] },
      rpc: { multiplayer_chat_send: { status: 400, body: { code: 'P0001', message: 'chat_banned:2026-11-01T00:00:00Z', details: null, hint: null } } },
      requests: [
        { body: { action: 'send_chat', code: roomCode, playerId: seatId, playerToken: seatToken, body: chatText, clientBuildId: CLIENT_BUILD_ID, clientPlatform: 'ios' }, auth: true },
        { body: { action: 'join_room', code: roomCode, displayName: 'Fulano da Silva', playerToken: seatToken, clientBuildId: CLIENT_BUILD_ID, clientPlatform: 'android' }, auth: true },
        { body: { action: 'get_room', code: roomCode, playerId: seatId, playerToken: seatToken } },
      ],
    })
    for (const step of steps) {
      expect(step.logs).toHaveLength(1)
      const line = JSON.stringify(step.logs[0])
      for (const secret of [seatToken, 'test-jwt', email, userId, otherUserId, seatId, roomId, roomCode, chatText, 'Fulano']) {
        expect(line, secret).not.toContain(secret)
      }
    }
    // A chat ban is logged by its code, not as `internal`, and without the expiry.
    expect(steps[0].body).toMatchObject({ ok: false, error: 'chat_banned:2026-11-01T00:00:00Z' })
    expect(steps[0].logs[0]).toMatchObject({ action: 'send_chat', ok: false, error: 'chat_banned', platform: 'ios', sql: 2, auth: 1 })
    // Seat claims log isAnonymous; reads log the viewer role.
    expect(steps[1].logs[0]).toMatchObject({ action: 'join_room', platform: 'android', isAnonymous: false })
    expect(steps[2].logs[0]).toMatchObject({ action: 'get_room', role: 'seat' })
  })
})

// The chat form refuses a message with an abuse term before sending it. The server holds the same
// rule, for a client that skips the form: the message never reaches the write RPC. An everyday swear
// is sent as it is, and masked on the screen of whoever keeps the filter on.
describe.runIf(denoAvailable)('multiplayer-room: the abuse filter of the chat send', () => {
  const seat = { code: roomCode, playerId: seatId, playerToken: seatToken, clientBuildId: CLIENT_BUILD_ID }
  const sent = (step: StepResult) => step.rpcCalls.filter((call) => call.name === 'multiplayer_chat_send')
  const message = (body: string) => ({ message: { id: 'm1', room_id: roomId, player_id: seatId, display_name: 'Fulano', is_member: false, body, created_at: '2026-11-24T12:00:00Z' } })

  it('refuses an abuse term, in any spelling the display-name filter reads, before the write', () => {
    const bodies = ['vai seu macaco', 'M4C4C0', 'e s t u p r a d o r', 'Nescau XTUPRADOR', 'n1gg3r']
    const steps = run({
      user,
      tables: { multiplayer_rooms: [room()] },
      rpc: { multiplayer_chat_send: { body: message('never sent') } },
      requests: bodies.map((body) => ({ body: { action: 'send_chat', ...seat, body }, auth: true })),
    })
    for (const [index, step] of steps.entries()) {
      expect(step.body, bodies[index]).toMatchObject({ ok: false, error: 'chat-message-not-allowed' })
      expect(sent(step), bodies[index]).toEqual([])
      // Logged by its code, and never with the text.
      expect(step.logs[0]).toMatchObject({ action: 'send_chat', ok: false, error: 'chat-message-not-allowed' })
      expect(JSON.stringify(step.logs)).not.toContain(bodies[index])
    }
  })

  it('sends an everyday swear and a clean message', () => {
    const bodies = ['que porra de gol', 'puta que pariu, que jogo', 'Scunthorpe United joga hoje', 'boa sorte a todos']
    const steps = bodies.map((body) => run({
      user,
      tables: { multiplayer_rooms: [room()] },
      rpc: { multiplayer_chat_send: { body: message(body) } },
      requests: [{ body: { action: 'send_chat', ...seat, body }, auth: true }],
    })[0])
    // "puta" is a term of the display-name tier: the form and the server refuse it alike.
    expect(steps.map((step) => step.body.ok)).toEqual([true, false, true, true])
    expect(steps[1].body).toMatchObject({ error: 'chat-message-not-allowed' })
    for (const index of [0, 2, 3]) {
      expect(sent(steps[index]).map((call) => call.args?.p_body)).toEqual([bodies[index]])
      expect((steps[index].body.messages as Row[])[0]).toMatchObject({ body: bodies[index] })
    }
  })
})

// An account with no nickname gets its first one from the name the lobby sends with the seat. That
// name passes the filter of a saved name (profile-name), or the account gets a default name.
describe.runIf(denoAvailable)('multiplayer-room: the first nickname of an account', () => {
  const firstName = (displayName: string) => {
    const [step] = run({
      user,
      tables: { multiplayer_rooms: [room()] },
      requests: [{ body: { action: 'join_room', code: roomCode, displayName, playerToken: seatToken, clientBuildId: CLIENT_BUILD_ID }, auth: true }],
    })
    const written = step.writes.filter((write) => write.table === 'profiles').map((write) => write.body?.display_name)
    expect(written, displayName).toHaveLength(1)
    return String(written[0])
  }

  it('keeps a clean name and replaces a refused one with a default name', () => {
    expect(firstName('Fulano da Silva')).toBe('Fulano da Silva')
    expect(firstName('Cuiaba 1907')).toBe('Cuiaba 1907')
    // "p0rr" is what the lobby sent for "p0rr@" when it cleaned the name before the request.
    for (const refused of ['Porra Louca', 'p.o.r.r.a', 'P0RR4', 'p0rr', 'P0RR 10', 'Cu FC', 'Shit United', 'Nate Higgers']) {
      expect(firstName(refused), refused).toMatch(/^Jogador[A-Z0-9]{4}$/)
    }
  })
})

// Weekend rotation (0173): the server draws the draft, the pool and the format of every new Weekend
// room with the CSPRNG and sends the draw to enter_weekend_league as p_rotation. Nothing the client
// sends can pick it.
const WEEKEND_DRAFTS = ['classic:full', 'classic:clubs', 'classic:nations', 'live:full']
const WEEKEND_FORMATS = ['knockout16', 'league16', 'groups16', 'champions16']
// get_room reads: the lean version read decides whether the room needs the settle path. Without
// cleanup work, a changed room is served from the snapshot read alone, with no full session read.
describe.skipIf(!denoAvailable)('get_room reads (Deno)', () => {
  const now = () => new Date().toISOString()
  const lobbyRoom = (extra: Row = {}) => {
    const seen = now()
    return {
      ...room(),
      visibility: 'public',
      league: 'worldcup',
      mode: 'groups',
      capacity: 8,
      seed: 1,
      engine_version: PREVIOUS_ENGINE_VERSION,
      host_player_id: seatId,
      current_round: 0,
      live_state: null,
      created_at: seen,
      updated_at: seen,
      started_at: null,
      // Two humans online: the lobby timer runs, so a fresh lobby has no cleanup work.
      settings: { lobbyReadyAt: seen },
      ...extra,
      players: room().players.map((player) => ({ ...player, display_name: 'Jogador', last_seen_at: seen, joined_at: seen })),
    }
  }
  const getRoom = (snapshotVersion?: string) => ({ body: { action: 'get_room', code: roomCode, ...(snapshotVersion ? { snapshotVersion } : {}) } })
  const roomReads = (step: StepResult) => step.selects.filter((select) => select.startsWith('multiplayer_rooms:'))
  const fullSessionRead = (select: string) => select.startsWith('multiplayer_rooms:*')
  const versionRead = (select: string) => select.includes('live_created_at:live_state->>createdAt')

  // Both versions this build plays take the lean path: the rooms of the previous version that are
  // still open and the rooms of the current one.
  it.each([PREVIOUS_ENGINE_VERSION, ENGINE_VERSION])('serves a changed room of engine v%d without the full session read when it has no cleanup work', (engineVersion) => {
    const [step] = run({ tables: { multiplayer_rooms: [lobbyRoom({ engine_version: engineVersion })] }, requests: [getRoom('v1:stale:0')] })
    expect(step.body).toMatchObject({ ok: true })
    expect((step.body.snapshot as Row).room).toMatchObject({ code: roomCode })
    const reads = roomReads(step)
    expect(reads.filter(versionRead)).toHaveLength(1)
    expect(reads.filter(fullSessionRead)).toEqual([])
    expect(step.rpcCalls.map((call) => call.name)).not.toContain('reconcile_multiplayer_room_presence')
  })

  it('keeps the full session read and the settle when the lean read finds cleanup work', () => {
    // A stale human in the lobby: the presence reconcile must run.
    const stale = lobbyRoom()
    stale.players[1] = { ...stale.players[1], last_seen_at: new Date(Date.now() - 10 * 60_000).toISOString() }
    const roomRow = { ...stale, players: undefined }
    const [step] = run({
      tables: { multiplayer_rooms: [stale], multiplayer_players: stale.players },
      rpc: { reconcile_multiplayer_room_presence: { body: roomRow } },
      requests: [getRoom('v1:stale:0')],
    })
    expect(step.body).toMatchObject({ ok: true })
    expect(roomReads(step).filter(fullSessionRead)).toHaveLength(1)
    expect(step.rpcCalls.map((call) => call.name)).toContain('reconcile_multiplayer_room_presence')
  })

  it('proves the seat of chat, heartbeat and draft progress from a lean room read', () => {
    const seat = { code: roomCode, playerId: seatId, playerToken: seatToken, clientBuildId: CLIENT_BUILD_ID }
    const steps = run({
      user,
      tables: { multiplayer_rooms: [lobbyRoom()], multiplayer_chat_messages: [] },
      rpc: { multiplayer_presence_beat: { body: { ok: true } } },
      requests: [
        { body: { action: 'list_chat', ...seat }, auth: true },
        { body: { action: 'heartbeat', ...seat }, auth: true },
        { body: { action: 'list_chat', ...seat, playerToken: 'another-token' }, auth: true },
      ],
    })
    expect(steps.map((step) => step.body.ok)).toEqual([true, true, false])
    expect(steps[2].body).toMatchObject({ error: 'player-not-found' })
    for (const step of steps) {
      const reads = roomReads(step)
      expect(reads).toHaveLength(1)
      expect(fullSessionRead(reads[0])).toBe(false)
      expect(reads[0]).not.toContain('live_state,')
      expect(reads[0]).toContain('guest_token_hash')
    }
  })

  it('keeps the full session read for a first poll and for a room of another engine', () => {
    const [first] = run({ tables: { multiplayer_rooms: [lobbyRoom()] }, requests: [getRoom()] })
    expect(first.body).toMatchObject({ ok: true })
    expect(roomReads(first).filter(fullSessionRead)).toHaveLength(1)

    const [old] = run({ tables: { multiplayer_rooms: [lobbyRoom({ engine_version: 5 })] }, requests: [getRoom('v1:stale:0')] })
    expect(old.body).toMatchObject({ ok: false, error: 'room-engine-version-mismatch' })
    expect(old.calls).toContain('PATCH /rest/v1/multiplayer_rooms')
  })
})

describe.skipIf(!denoAvailable)('mark_live_ready (Deno)', () => {
  const liveScenario = (readyPlayerIds: string[]) => {
    const createdAt = new Date(Date.now() - 30_000).toISOString()
    const seen = new Date().toISOString()
    const liveState = {
      engineVersion: ENGINE_VERSION,
      roundNumber: 1,
      createdAt,
      speed: 'normal',
      readyPlayerIds,
      fixtures: [{ id: 'm1', homePlayerId: seatId, awayPlayerId: targetId, homeName: 'A', awayName: 'B', homeGoals: 1, awayGoals: 0, duration: 90, events: [] }],
    }
    const liveRoom = {
      ...room(),
      status: 'live',
      visibility: 'public',
      league: 'worldcup',
      mode: 'groups',
      capacity: 8,
      seed: 1,
      host_player_id: seatId,
      current_round: 1,
      live_state: liveState,
      created_at: createdAt,
      updated_at: createdAt,
      started_at: createdAt,
      players: room().players.map((player) => ({ ...player, draft_status: 'confirmed', display_name: 'Jogador', formation_id: '4-3-3', average: 80, xi: [], draft_ops: [['p', 0, 0]], last_seen_at: seen, joined_at: createdAt })),
    }
    const merged = { ...liveRoom, players: undefined, live_state: { ...liveState, readyPlayerIds: [seatId] } }
    return { liveRoom, merged }
  }
  const ready = { body: { action: 'mark_live_ready', code: roomCode, playerId: seatId, playerToken: seatToken, clientBuildId: CLIENT_BUILD_ID }, auth: true }

  it('answers with the merged room and the seats it already read, without reading the room again', () => {
    // The room is already in its merged state, so get_room reads what the database holds after the merge.
    const { liveRoom, merged } = liveScenario([seatId])
    const [mark, poll] = run({
      user,
      tables: { multiplayer_rooms: [liveRoom] },
      rpc: { merge_multiplayer_live_ready: { body: merged } },
      requests: [ready, { body: { action: 'get_room', code: roomCode } }],
    })
    expect(mark.body).toMatchObject({ ok: true })
    // One read of the room: the session. No snapshot read after the merge.
    expect(mark.selects.filter((select) => select.startsWith('multiplayer_rooms:'))).toEqual([expect.stringMatching(/^multiplayer_rooms:\*,/)])
    const comparable = (snapshot: Row) => ({
      room: snapshot.room,
      // The fake API returns every column whatever the select asks, so the get_room side carries the
      // token hash here; the real snapshot select does not include it.
      players: (snapshot.players as Row[]).map((source) => {
        const player = { ...source }
        delete player.draft_ops
        delete player.guest_token_hash
        if (player.id === seatId) player.last_seen_at = 'just now'
        return player
      }),
    })
    expect(comparable(mark.body.snapshot as Row)).toEqual(comparable(poll.body.snapshot as Row))
    // The caller keeps its own draft ops, as from getSnapshot; the others' are stripped.
    const markPlayers = (mark.body.snapshot as { players: Row[] }).players
    expect(markPlayers.find((player) => player.id === seatId)?.draft_ops).toEqual([['p', 0, 0]])
    expect(markPlayers.find((player) => player.id === targetId)).not.toHaveProperty('draft_ops')
    // The session read is `*`: the answer must only carry the snapshot columns, never a token hash.
    for (const player of markPlayers) expect(player).not.toHaveProperty('guest_token_hash')
    expect(Date.parse(String(markPlayers.find((player) => player.id === seatId)?.last_seen_at))).toBeGreaterThan(Date.now() - 60_000)
  })

  // The app sends the ready of a seat whose campaign is over when the last match ends on its
  // screen, and repeats it until the server takes it. The server ends the round later, after the
  // longest stoppage time of the round (holdMs). In between nothing can be marked: the answer is
  // the room as it is.
  const stoppageScenario = (elapsedMs = 23_000) => {
    // Normal speed: the 90 minutes end at 21.6 s. With 60 s of stoppage time the broadcast is on.
    const { liveRoom } = liveScenario([])
    const createdAt = new Date(Date.now() - elapsedMs).toISOString()
    return { ...liveRoom, live_state: { ...liveRoom.live_state, createdAt, duration: 90, holdMs: 60_000 }, created_at: createdAt, updated_at: createdAt, started_at: createdAt }
  }
  const roomReadKinds = (step: StepResult) => step.selects
    .filter((select) => select.startsWith('multiplayer_rooms:'))
    .map((select) => select.includes('live_hold:live_state->holdMs') ? 'lean'
      : select.startsWith('multiplayer_rooms:*') ? 'session'
      : select.includes(',live_state,') ? 'snapshot' : 'other')
  const poll = { body: { action: 'get_room', code: roomCode } }

  it('answers a ready sent before the end of the broadcast from the snapshot the polls cached: one lean read, no merge, the cache kept', () => {
    const [first, early, repeat, last] = run({
      user,
      tables: { multiplayer_rooms: [stoppageScenario()] },
      rpc: { merge_multiplayer_live_ready: { body: null } },
      requests: [poll, ready, ready, poll],
    })
    // The poll filled the snapshot cache of the isolate (a first poll also reads the session).
    expect(roomReadKinds(first)).toEqual(['session', 'snapshot'])
    for (const step of [early, repeat]) {
      expect(step.body).toMatchObject({ ok: true })
      expect(step.rpcCalls.map((call) => call.name)).toEqual([])
      // The seat is proved by the lean read; the room itself comes from the cache.
      expect(roomReadKinds(step)).toEqual(['lean'])
      expect(step.selects.find((select) => select.startsWith('multiplayer_rooms:'))).toContain('guest_token_hash')
      // The seat was seen.
      expect(step.calls).toContain('PATCH /rest/v1/multiplayer_players')
      const snapshot = step.body.snapshot as { room: Row; players: Row[] }
      expect(snapshot.room).toEqual((first.body.snapshot as { room: Row }).room)
      expect((snapshot.room.live_state as Row).readyPlayerIds).toEqual([])
      // The answer is the snapshot of the seat: its own draft ops and nobody else's.
      expect(snapshot.players.find((player) => player.id === seatId)?.draft_ops).toEqual([['p', 0, 0]])
      expect(snapshot.players.find((player) => player.id === targetId)).not.toHaveProperty('draft_ops')
    }
    // The readies wrote nothing to the room, so the next poll still has the cached snapshot.
    expect(roomReadKinds(last)).toEqual(['session'])
    expect(last.body.snapshot).toEqual(first.body.snapshot)
  })

  it('answers an early ready from one read of the room when the isolate holds no snapshot of it', () => {
    const [early, repeat, next] = run({
      user,
      tables: { multiplayer_rooms: [stoppageScenario()] },
      rpc: { merge_multiplayer_live_ready: { body: null } },
      requests: [ready, ready, poll],
    })
    for (const step of [early, repeat]) {
      expect(step.body).toMatchObject({ ok: true })
      expect(step.rpcCalls.map((call) => call.name)).toEqual([])
      expect(roomReadKinds(step)).toEqual(['session'])
      expect(((step.body.snapshot as { room: Row }).room.live_state as Row).readyPlayerIds).toEqual([])
    }
    expect(roomReadKinds(next)).toEqual(['session', 'snapshot'])
  })

  it('proves the seat before an early ready gets the cached snapshot', () => {
    const [, wrongToken, noSeat, otherAccount] = run({
      user,
      tables: { multiplayer_rooms: [stoppageScenario()] },
      requests: [
        poll,
        { ...ready, body: { ...ready.body, playerToken: 'another-token' } },
        { ...ready, body: { ...ready.body, playerId: '99999999-9999-4999-8999-999999999999' } },
        // The seat of the other account, with a token that is not its own.
        { ...ready, body: { ...ready.body, playerId: targetId } },
      ],
    })
    for (const step of [wrongToken, noSeat, otherAccount]) {
      expect(step.body).toMatchObject({ ok: false, error: 'player-not-found' })
      expect(step.body).not.toHaveProperty('snapshot')
      expect(roomReadKinds(step)).toEqual(['lean'])
      expect(step.calls).not.toContain('PATCH /rest/v1/multiplayer_players')
    }
  })

  it('sends a ready to the full path when the cached snapshot is of another round', async () => {
    const { createHash } = await import('node:crypto')
    // The poll caches round 1. Before the ready arrives the room is in the broadcast of round 2.
    const roundOne = stoppageScenario(24_000)
    const roundTwoStart = new Date(Date.now() - 23_000).toISOString()
    const roundTwo = {
      ...roundOne,
      current_round: 2,
      live_state: { ...roundOne.live_state, roundNumber: 2, createdAt: roundTwoStart },
      updated_at: roundTwoStart,
      players: roundOne.players.map((player) => {
        const { guest_token: token, ...seat } = player as Row
        return token ? { ...seat, guest_token_hash: createHash('sha256').update(String(token)).digest('hex') } : seat
      }),
    }
    const [, late] = run({
      user,
      tables: { multiplayer_rooms: [roundOne] },
      requests: [poll, { ...ready, tables: { multiplayer_rooms: [roundTwo] } } as Scenario['requests'][number]],
    })
    expect(late.body).toMatchObject({ ok: true })
    expect(roomReadKinds(late)).toEqual(['lean', 'session'])
    const snapshot = late.body.snapshot as { room: Row }
    expect(snapshot.room.current_round).toBe(2)
    expect((snapshot.room.live_state as Row).createdAt).toBe(roundTwoStart)
    // Round 2 is still on the air: the full path marks nobody either.
    expect(late.rpcCalls.map((call) => call.name)).not.toContain('merge_multiplayer_live_ready')
  })

  it('marks the seat ready after the end of the broadcast with the reads it had before, cached snapshot or not', () => {
    // 90 minutes and 4 s of stoppage time end at 25.6 s.
    const { liveRoom, merged } = liveScenario([])
    const createdAt = new Date(Date.now() - 40_000).toISOString()
    const over = { ...liveRoom, live_state: { ...liveRoom.live_state, createdAt, duration: 90, holdMs: 4_000 }, updated_at: createdAt }
    const scenario = {
      user,
      tables: { multiplayer_rooms: [over] },
      rpc: { merge_multiplayer_live_ready: { body: { ...merged, live_state: { ...over.live_state, readyPlayerIds: [seatId] } } } },
    }
    const [cold] = run({ ...scenario, requests: [ready] })
    const [, warm] = run({ ...scenario, requests: [poll, ready] })
    for (const step of [cold, warm]) {
      expect(step.body).toMatchObject({ ok: true })
      expect(step.rpcCalls.map((call) => call.name)).toContain('merge_multiplayer_live_ready')
      expect(((step.body.snapshot as { room: Row }).room.live_state as Row).readyPlayerIds).toEqual([seatId])
      // The cached snapshot says the broadcast is over: no lean read, the session read as before.
      expect(roomReadKinds(step)).toEqual(['session'])
    }
  })

  it('writes the head-to-head rows of a round once per isolate, not on every ready click', () => {
    const createdAt = new Date(Date.now() - 30_000).toISOString()
    const seen = new Date().toISOString()
    const liveState = {
      engineVersion: ENGINE_VERSION,
      roundNumber: 1,
      createdAt,
      speed: 'normal',
      readyPlayerIds: [],
      fixtures: [{ id: 'm1', homePlayerId: seatId, awayPlayerId: targetId, homeName: 'A', awayName: 'B', homeGoals: 1, awayGoals: 0, duration: 90, events: [] }],
    }
    const liveRoom = {
      ...room(),
      status: 'live',
      visibility: 'public',
      league: 'worldcup',
      mode: 'groups',
      capacity: 8,
      seed: 1,
      host_player_id: seatId,
      current_round: 1,
      live_state: liveState,
      created_at: createdAt,
      updated_at: createdAt,
      started_at: createdAt,
      players: room().players.map((player) => ({ ...player, draft_status: 'confirmed', display_name: 'Jogador', last_seen_at: seen, joined_at: createdAt })),
    }
    const merged = { ...liveRoom, players: undefined, live_state: { ...liveState, readyPlayerIds: [seatId] } }
    const ready = { body: { action: 'mark_live_ready', code: roomCode, playerId: seatId, playerToken: seatToken, clientBuildId: CLIENT_BUILD_ID }, auth: true }
    const steps = run({
      user,
      tables: { multiplayer_rooms: [liveRoom] },
      rpc: { merge_multiplayer_live_ready: { body: merged } },
      requests: [ready, ready],
    })
    const headToHeadWrites = (step: StepResult) => step.calls.filter((call) => call === 'POST /rest/v1/multiplayer_head_to_head_matches').length
    for (const step of steps) expect(step.body).toMatchObject({ ok: true })
    expect(steps.map(headToHeadWrites)).toEqual([1, 0])
    // The ready window had no seat to merge on its own, so no presence reconcile ran.
    for (const step of steps) expect(step.rpcCalls.map((call) => call.name)).toEqual(['merge_multiplayer_live_ready'])
  })
})

// The kickoff of a round (advanceLiveRound) stores what the round builder returns after the shell
// cleaned it (_shared/multiplayerLiveRound.ts). A league room in two zones sends each zone as a
// group of 15 seats: the room page draws the zone table from that group.
describe.skipIf(!denoAvailable)('start_live_round of a league room (Deno)', () => {
  const POSITIONS = ['GOL', 'LD', 'ZAG', 'ZAG', 'LE', 'VOL', 'MEI', 'MEI', 'PD', 'PE', 'CA']
  const seat = (slot: number) => `00000000-0000-4000-8000-${String(slot).padStart(12, '0')}`
  // A full room in `ready`, hosted by the caller: 6 accounts and the rest CPUs, every XI confirmed.
  const readyRoom = (competition: MultiplayerCompetition, currentRound: number, liveState: Row | null) => {
    const now = new Date().toISOString()
    const capacity = MULTIPLAYER_ROOM_SIZES[competition][0]
    return {
      id: roomId,
      code: roomCode,
      visibility: 'private',
      status: 'ready',
      engine_version: ENGINE_VERSION,
      competition,
      ...multiplayerCompetitionConfig(competition),
      capacity,
      seed: 20261130,
      host_player_id: seat(1),
      current_round: currentRound,
      live_state: liveState,
      settings: { roundSpeed: 'fast' },
      created_at: now,
      updated_at: now,
      started_at: now,
      players: Array.from({ length: capacity }, (_, index) => {
        const slot = index + 1
        return {
          id: seat(slot),
          room_id: roomId,
          slot_number: slot,
          display_name: slot <= 6 ? `Tecnica ${slot}` : `Clube ${slot}`,
          draft_status: 'confirmed',
          is_cpu: slot > 6,
          auth_user_id: slot === 1 ? userId : null,
          ...(slot === 1 ? { guest_token: seatToken } : {}),
          picks_count: 11,
          average: 70 + (slot % 15),
          xi: POSITIONS.map((pos, at) => ({ pos, name: `Jogador ${slot}-${at}`, overall: 68 + ((slot * 7 + at * 3) % 26) })),
          formation_id: '4-3-3',
          last_seen_at: now,
          joined_at: now,
        }
      }),
    }
  }
  // One kickoff through the router: the live_state of the write that moves the room to `live`.
  const kickoff = (competition: MultiplayerCompetition, currentRound: number, liveState: Row | null): Row => {
    const ready = readyRoom(competition, currentRound, liveState)
    const [step] = run({
      user,
      tables: { multiplayer_rooms: [ready], multiplayer_players: ready.players },
      // Both writes of the kickoff (the claim, then the round) return the room.
      updates: { multiplayer_rooms: { ...ready, players: undefined } },
      requests: [{ body: { action: 'start_live_round', code: roomCode, playerId: seat(1), playerToken: seatToken, speed: 'fast', clientBuildId: CLIENT_BUILD_ID }, auth: true }],
    })
    expect(step.body).toMatchObject({ ok: true })
    const write = step.writes.find((entry) => entry.table === 'multiplayer_rooms' && entry.body?.status === 'live')
    expect(write?.body).toMatchObject({ status: 'live', current_round: currentRound + 1 })
    return write!.body!.live_state as Row
  }
  type Group = { id: string; playerIds: string[]; table: Row[] }

  for (const competition of ['argentina', 'mls'] as const) {
    it(`${competition}: the round stored keeps the 15 seats and the 15 rows of each zone`, () => {
      // Three kickoffs, each from the round the previous one stored.
      let liveState: Row | null = null
      for (let currentRound = 0; currentRound < 3; currentRound += 1) {
        liveState = kickoff(competition, currentRound, liveState)
        expect(liveState).toMatchObject({ roundNumber: currentRound + 1, phase: 'league', engineVersion: ENGINE_VERSION })
        const zones = liveState.groups as Group[]
        expect(zones.map((zone) => zone.id)).toEqual(['A', 'B'])
        expect(zones.map((zone) => zone.playerIds.length)).toEqual([15, 15])
        expect(new Set(zones.flatMap((zone) => zone.playerIds))).toEqual(new Set(Array.from({ length: 30 }, (_, index) => seat(index + 1))))
        const table = liveState.table as Row[]
        expect(table).toHaveLength(30)
        for (const zone of zones) {
          expect(zone.table).toEqual(table.filter((row) => zone.playerIds.includes(String(row.playerId))))
          expect(zone.table).toHaveLength(15)
          for (const row of zone.table) expect(row.played).toBe(currentRound + 1)
        }
      }
    })
  }

  it('keeps the groups of 4 of a Libertadores room, and one table of 18 and of 26 for Liga MX and the Brasileirão Mata-Mata', () => {
    const groups = kickoff('libertadores', 0, null).groups as Group[]
    expect(groups).toHaveLength(8)
    for (const group of groups) {
      expect(group.playerIds).toHaveLength(4)
      expect(group.table.map((row) => row.playerId).sort()).toEqual([...group.playerIds].sort())
    }
    for (const [competition, clubs] of [['ligamx', 18], ['brasileirao_knockout', 26]] as const) {
      const liveState = kickoff(competition, 0, null)
      expect(liveState.groups).toBeUndefined()
      expect(liveState.table).toHaveLength(clubs)
    }
  })
})

const enterWeekend = (extra: Row = {}) => ({
  body: { action: 'enter_weekend', clientBuildId: CLIENT_BUILD_ID, liveDraft: 1, weekendGroups: 1, weekendRotation: 1, ...extra },
  auth: true,
})
const weekendRpcArgs = (step: StepResult) => step.rpcCalls.filter((call) => call.name === 'enter_weekend_league').map((call) => call.args ?? {})
// The database says engine v8 already started (engine_version_starts_at): new rooms are v8.
const STARTED = '2000-01-01T00:00:00+00:00'
const watchRpc = { enter_weekend_league: { body: { watchCode: 'WATCH1' } }, engine_version_starts_at: { body: STARTED } }

describe.skipIf(!denoAvailable)('Engine version by date (Deno)', () => {
  // Engine v8 ships ahead of its start: the functions play v7 until the start of season 7, read from
  // the database, and a room keeps the version it was created on.
  //
  // Every run fixes the router's clock (`now`): the router runs in another process (Deno), so a test
  // that reads the clock of vitest compares two clocks. A process clock moved for vitest alone (a
  // date preload) then says ENGINE_VERSION while the router, on the real date, still plays the
  // previous one.
  const startsAtMs = Date.parse(ENGINE_VERSION_STARTS_AT)
  const justBeforeTheStart = new Date(startsAtMs - 1).toISOString()
  const atTheStart = new Date(startsAtMs).toISOString()
  const aWeekAfterTheStart = new Date(startsAtMs + 7 * 86_400_000).toISOString()

  it('creates a Weekend room on the version live at the start read from the database, and says so', () => {
    const now = aWeekAfterTheStart
    const later = new Date(Date.parse(now) + 86_400_000).toISOString()
    for (const [startsAt, version] of [[later, PREVIOUS_ENGINE_VERSION], [STARTED, ENGINE_VERSION]] as const) {
      const [step] = run({ now, user, rpc: { ...watchRpc, engine_version_starts_at: { body: startsAt } }, requests: [enterWeekend()] })
      expect(step.rpcCalls.filter((call) => call.name === 'engine_version_starts_at').map((call) => call.args)).toEqual([{ p_engine_version: ENGINE_VERSION }])
      expect(weekendRpcArgs(step)[0], startsAt).toMatchObject({ p_engine_version: version })
      expect(step.body, startsAt).toMatchObject({
        ok: true,
        engineVersion: version,
        engineSchedule: { version: ENGINE_VERSION, startsAt: new Date(startsAt).toISOString() },
      })
    }
  })

  it('falls back to ENGINE_VERSION_STARTS_AT when the database does not answer', () => {
    // Both sides of the constant: the last millisecond before it and its first one.
    for (const [now, version] of [[justBeforeTheStart, PREVIOUS_ENGINE_VERSION], [atTheStart, ENGINE_VERSION]] as const) {
      expect(engineVersionAt(Date.parse(now)), now).toBe(version)
      const [step] = run({ now, user, rpc: { ...watchRpc, engine_version_starts_at: { status: 500, body: { message: 'boom' } } }, requests: [enterWeekend()] })
      expect(step.body, now).toMatchObject({ ok: true, engineVersion: version, engineSchedule: { version: ENGINE_VERSION, startsAt: new Date(ENGINE_VERSION_STARTS_AT).toISOString() } })
      expect(weekendRpcArgs(step)[0], now).toMatchObject({ p_engine_version: version })
      expect(step.warns.some((warn) => warn.includes('engine_version_starts_at unavailable')), now).toBe(true)
    }
  })

  it('keeps a room of the previous version after the start, and closes an older one', () => {
    const now = aWeekAfterTheStart
    const listChat = { body: { action: 'list_chat', code: roomCode, playerId: seatId, playerToken: seatToken, clientBuildId: CLIENT_BUILD_ID }, auth: true }
    const [kept] = run({ now, user, rpc: watchRpc, tables: { multiplayer_rooms: [{ ...room(), engine_version: PREVIOUS_ENGINE_VERSION }] }, requests: [listChat] })
    expect(kept.body).toMatchObject({ ok: true })
    const [closed] = run({ now, user, rpc: watchRpc, tables: { multiplayer_rooms: [{ ...room(), engine_version: PREVIOUS_ENGINE_VERSION - 1 }] }, requests: [listChat] })
    expect(closed.body).toMatchObject({ ok: false, error: 'room-engine-version-mismatch' })
  })
})

// The top-level `engineVersion` of an answer (responseEngineVersion in _shared/engineSchedule.ts).
// A client of the build before reads any version above its own as "update" (src/engineSkew.ts), and
// that stops its draft. So an answer about a room carries the version of that room: the client ends
// the room it began, and reads the update on the answers that are about no room, which is where a
// new game starts.
describe.skipIf(!denoAvailable)('The engine version an answer carries (Deno)', () => {
  // What a tab of the build before sends with every request: its version and its fingerprint (the
  // last entry of the rollout list, which the server gives back to it).
  const previousBuild = {
    engineVersion: PREVIOUS_ENGINE_VERSION,
    engineFingerprint: MULTIPLAYER_ROLLOUT_ENGINE_FINGERPRINTS[MULTIPLAYER_ROLLOUT_ENGINE_FINGERPRINTS.length - 1],
    clientBuildId: CLIENT_BUILD_ID,
  }
  const seat = { code: roomCode, playerId: seatId, playerToken: seatToken }
  // Every run of this block fixes the router's clock (`now`), and the stamps of its rooms come from
  // that clock. The router measures the age of a room with Date.now() (the 20 s a `ready` room
  // waits for its kick-off, the end of a broadcast): with stamps from the clock of vitest, the time
  // the machine took to reach a test was part of its scenario, and a slow run got another read.
  // The moment is past ENGINE_VERSION_STARTS_AT, and the version comes from the start the database
  // answers: in the last test that start is a day ahead of this clock, against the constant.
  const now = new Date(Date.parse(ENGINE_VERSION_STARTS_AT) + 7 * 86_400_000).toISOString()
  const seen = now
  const roomOf = (engineVersion: number) => {
    const base = room()
    return { ...base, engine_version: engineVersion, updated_at: seen, created_at: seen, players: base.players.map((player) => ({ ...player, last_seen_at: seen, joined_at: seen })) }
  }
  const roomRpc = (engineVersion: number) => ({
    ...watchRpc,
    reconcile_multiplayer_room_presence: { body: { id: roomId, code: roomCode, status: 'lobby', settings: {}, engine_version: engineVersion } },
    multiplayer_presence_beat: { body: { ok: true } },
    list_public_multiplayer_rooms: { body: [] },
  })
  // After this request the instance knows that ENGINE_VERSION started (it reads the start from the
  // database when a room is created): the version live now is ENGINE_VERSION.
  const afterTheStart = enterWeekend(previousBuild)
  // The requests a seated tab makes while it plays a room, and one whose answer is an error.
  const inTheRoom: { body: Row; auth?: boolean }[] = [
    { body: { action: 'get_room', ...seat, ...previousBuild } },
    { body: { action: 'heartbeat', ...seat, ...previousBuild }, auth: true },
    { body: { action: 'list_chat', ...seat, ...previousBuild }, auth: true },
    { body: { action: 'draft_progress', ...seat, picksCount: 1, ...previousBuild }, auth: true },
    { body: { action: 'confirm_draft', ...seat, ...previousBuild }, auth: true },
    { body: { action: 'live_draft_state', ...seat, ...previousBuild } },
    { body: { action: 'player_profile', code: roomCode, target_player_id: targetId, ...previousBuild }, auth: true },
    { body: { action: 'send_chat', ...seat, body: chatText, ...previousBuild }, auth: true },
    { body: { action: 'leave_room', ...seat, ...previousBuild }, auth: true },
  ]
  // The requests that name no room: the Weekend card of every screen, the lobby lists, and the
  // moderation role the sheet of a player asks for.
  const outsideARoom: { body: Row; auth?: boolean }[] = [
    { body: { action: 'weekend_status', ...previousBuild } },
    { body: { action: 'list_public', ...previousBuild } },
    { body: { action: 'list_my_rooms', ...previousBuild }, auth: true },
    { body: { action: 'chat_moderation_role', ...previousBuild }, auth: true },
  ]
  // Refused for its shape (no picksCount) before any room is read.
  const refusedBeforeTheRead = { body: { action: 'draft_progress', ...seat, ...previousBuild }, auth: true }
  const stamps = (steps: StepResult[]) => steps.map((step) => step.body.engineVersion)
  const answersOf = (steps: StepResult[]) => steps.map((step) => step.body.ok === true ? 'ok' : String(step.body.error))
  const playRoomOf = (engineVersion: number, requests = [...inTheRoom, ...outsideARoom], status = 'lobby') => run({
    now,
    user,
    rpc: roomRpc(engineVersion),
    tables: { multiplayer_rooms: [{ ...roomOf(engineVersion), status }] },
    requests: [afterTheStart, ...requests],
  })

  // src/engineSkew.ts as the build before runs it: its ENGINE_VERSION is this build's
  // PREVIOUS_ENGINE_VERSION. It keeps one server identity, the one of the last answer.
  async function verdictsOfTheBuildBefore(steps: StepResult[]): Promise<(string | null)[]> {
    vi.resetModules()
    vi.doMock('../src/engine/engineVersion', async (original) => {
      const actual = await original<typeof import('../src/engine/engineVersion')>()
      return {
        ...actual,
        ENGINE_VERSION: actual.PREVIOUS_ENGINE_VERSION,
        PREVIOUS_ENGINE_VERSION: actual.PREVIOUS_ENGINE_VERSION - 1,
        SUPPORTED_ENGINE_VERSIONS: [actual.PREVIOUS_ENGINE_VERSION - 1, actual.PREVIOUS_ENGINE_VERSION],
      }
    })
    try {
      const before = await import('../src/engineSkew')
      return steps.map(({ body }) => {
        before.noteServerEngine(body.engineVersion, body.engineFingerprint, body.clientBuildId, body.acceptedClientBuildIds, body.engineSchedule)
        return before.engineSkew()
      })
    } finally {
      vi.doUnmock('../src/engine/engineVersion')
      vi.resetModules()
    }
  }

  it('answers about a room of the previous version with that version after the start, and says the version live now anywhere else', async () => {
    const [started, ...steps] = playRoomOf(PREVIOUS_ENGINE_VERSION)
    const roomSteps = steps.slice(0, inTheRoom.length)
    const otherSteps = steps.slice(inTheRoom.length)
    expect(started.body).toMatchObject({ ok: true, weekendWatchCode: 'WATCH1', engineVersion: ENGINE_VERSION })
    // Answers that went well and answers that are an error: all of them are about the room.
    expect(answersOf(roomSteps)).toEqual(['ok', 'ok', 'ok', 'record_multiplayer_draft_progress-failed', 'player-not-found', 'live-draft-missing', 'ok', 'multiplayer_chat_send-failed', 'ok'])
    expect(stamps(roomSteps)).toEqual(roomSteps.map(() => PREVIOUS_ENGINE_VERSION))
    expect(roomSteps[0].body).toMatchObject({ snapshot: { room: { code: roomCode, engine_version: PREVIOUS_ENGINE_VERSION } } })
    // The answers about no room come after the ones about the room, from the same instance: what
    // it learned about that room does not reach them.
    expect(answersOf(otherSteps)).toEqual(['ok', 'ok', 'ok', 'ok'])
    expect(stamps(otherSteps)).toEqual(otherSteps.map(() => ENGINE_VERSION))
    // The moment of the start goes with every answer, whatever its version.
    for (const step of steps) expect(step.body.engineSchedule).toEqual({ version: ENGINE_VERSION, startsAt: new Date(STARTED).toISOString() })

    // The poll of a room that did not change returns no room: the version comes from the read.
    // (A room between the draft and the kick-off: the fake room of the lobby always has work due.)
    const [, polled] = playRoomOf(PREVIOUS_ENGINE_VERSION, [inTheRoom[0]], 'ready')
    const { snapshotVersion } = polled.body
    expect(typeof snapshotVersion).toBe('string')
    const [, unchanged] = playRoomOf(PREVIOUS_ENGINE_VERSION, [{ body: { ...inTheRoom[0].body, snapshotVersion } }], 'ready')
    expect(unchanged.body).toMatchObject({ ok: true, unchanged: true, engineVersion: PREVIOUS_ENGINE_VERSION })
    expect(unchanged.body.snapshot).toBeUndefined()

    // A tab of the build before plays that room to the end with no update request, and reads the
    // update on the first answer that is about no room. This build plays both versions.
    expect(await verdictsOfTheBuildBefore([...roomSteps, unchanged])).toEqual([...roomSteps, unchanged].map(() => null))
    expect(await verdictsOfTheBuildBefore(otherSteps)).toEqual(otherSteps.map(() => 'client-behind'))
    // The limit: that tab keeps the last answer only, and two of its requests name no room while
    // it is in one. The poll of its Weekend card (weekend_status, every 1 to 5 minutes on any
    // screen) and the moderation role of a player's sheet say the version live now, which that tab
    // needs before it starts a Daily. It reads the update from then until the next answer about
    // the room (the heartbeat at the latest), which takes it back.
    expect(await verdictsOfTheBuildBefore([roomSteps[0], otherSteps[0], roomSteps[1], otherSteps[3], roomSteps[2]]))
      .toEqual([null, 'client-behind', null, 'client-behind', null])
    try {
      for (const { body } of steps) {
        resetEngineSkew()
        noteServerEngine(body.engineVersion, body.engineFingerprint, body.clientBuildId, body.acceptedClientBuildIds, body.engineSchedule)
        expect(engineSkew(), String(body.engineVersion)).toBeNull()
      }
    } finally {
      resetEngineSkew()
    }
  })

  it('takes the version from the read of the request itself, on an instance that never saw the room', () => {
    // Each request alone, on a new instance: nothing was learned from an earlier request.
    for (const request of inTheRoom) {
      const [, alone] = playRoomOf(PREVIOUS_ENGINE_VERSION, [request])
      expect(alone.body.engineVersion, String(request.body.action)).toBe(PREVIOUS_ENGINE_VERSION)
    }
    // The limit: a request refused before its room is read is answered with the version of the
    // room only by an instance that already read that room. A new instance says the version live now.
    const [, known, refusedAfter] = playRoomOf(PREVIOUS_ENGINE_VERSION, [inTheRoom[0], refusedBeforeTheRead])
    expect(known.body.engineVersion).toBe(PREVIOUS_ENGINE_VERSION)
    expect(refusedAfter.body).toMatchObject({ ok: false, error: 'invalid-progress', engineVersion: PREVIOUS_ENGINE_VERSION })
    expect(refusedAfter.selects).toEqual([])
    const [, refusedAlone] = playRoomOf(PREVIOUS_ENGINE_VERSION, [refusedBeforeTheRead])
    expect(refusedAlone.body).toMatchObject({ ok: false, error: 'invalid-progress', engineVersion: ENGINE_VERSION })
  })

  // The fake API returns every column whatever the select asks, so the version on the answer does
  // not prove that the read asked for it: the columns of the read are pinned here. A read of the
  // room with its seats is `*` or names its columns (the request sends the select without spaces).
  const roomColumns = (select: string) => select.slice('multiplayer_rooms:'.length).split(',players:')[0].split(',')
  const readsTheRoomVersion = (step: StepResult) => step.selects
    .filter((select) => select.startsWith('multiplayer_rooms:') && select.includes(',players:'))
    .some((select) => {
      const columns = roomColumns(select)
      return columns.includes('*') || (columns.includes('code') && columns.includes('engine_version'))
    })
  const leanRead = (select: string) => select.startsWith('multiplayer_rooms:') && select.includes('live_hold:live_state->holdMs')

  it('asks for the code and the version of the room in the read of every request about it, the lean reads too', () => {
    // Chat, heartbeat and draft progress read the room without live_state, xi and draft_ops.
    const leanActions = ['heartbeat', 'list_chat', 'draft_progress', 'send_chat']
    // Each request alone, on a new instance.
    for (const request of inTheRoom) {
      const action = String(request.body.action)
      const [, alone] = playRoomOf(PREVIOUS_ENGINE_VERSION, [request])
      expect(readsTheRoomVersion(alone), action).toBe(true)
      expect(alone.body.engineVersion, action).toBe(PREVIOUS_ENGINE_VERSION)
      if (!leanActions.includes(action)) continue
      const reads = alone.selects.filter((select) => select.startsWith('multiplayer_rooms:'))
      expect(reads.map(leanRead), action).toEqual([true])
      expect(roomColumns(reads[0]), action).toEqual(expect.arrayContaining(['code', 'engine_version']))
    }
  })

  it('says the version of the room on a poll served without the session read', () => {
    // A room between the draft and the kick-off has no cleanup work: the poll of a changed room is
    // the lean read and the snapshot, with no session read.
    const [, changed] = playRoomOf(PREVIOUS_ENGINE_VERSION, [{ body: { ...inTheRoom[0].body, snapshotVersion: 'v1:stale:0' } }], 'ready')
    expect(changed.body).toMatchObject({ ok: true, engineVersion: PREVIOUS_ENGINE_VERSION, snapshot: { room: { code: roomCode, engine_version: PREVIOUS_ENGINE_VERSION } } })
    const reads = changed.selects.filter((select) => select.startsWith('multiplayer_rooms:'))
    expect(reads.filter((select) => select.startsWith('multiplayer_rooms:*'))).toEqual([])
    expect(reads.filter(leanRead)).toHaveLength(1)
    expect(readsTheRoomVersion(changed)).toBe(true)

    // The poll of a room that did not change returns no room and makes the lean read alone: the
    // version of the answer is the one that read brought.
    const { snapshotVersion } = changed.body
    expect(typeof snapshotVersion).toBe('string')
    const [, unchanged] = playRoomOf(PREVIOUS_ENGINE_VERSION, [{ body: { ...inTheRoom[0].body, snapshotVersion } }], 'ready')
    expect(unchanged.body).toMatchObject({ ok: true, unchanged: true, engineVersion: PREVIOUS_ENGINE_VERSION })
    const unchangedReads = unchanged.selects.filter((select) => select.startsWith('multiplayer_rooms:'))
    expect(unchangedReads.map(leanRead)).toEqual([true])
    expect(roomColumns(unchangedReads[0])).toEqual(expect.arrayContaining(['code', 'engine_version']))
  })

  // The ready click of the broadcast. Before the end of the broadcast it changes nothing and is
  // answered from the snapshot the polls cached (one lean read) or, on an instance that holds none,
  // from the session read; after the end it marks the seat. All of them are about the room.
  it('says the version of the room on every answer of a ready click of the broadcast, on a new instance too', async () => {
    const liveRoomOf = (engineVersion: number, elapsedMs: number, holdMs: number) => {
      const createdAt = new Date(Date.parse(now) - elapsedMs).toISOString()
      const base = roomOf(engineVersion)
      return {
        ...base,
        status: 'live',
        visibility: 'public',
        league: 'worldcup',
        mode: 'groups',
        capacity: 8,
        seed: 1,
        host_player_id: seatId,
        current_round: 1,
        // Normal speed: the 90 minutes end at 21.6 s, and the broadcast at that plus holdMs.
        live_state: {
          engineVersion,
          roundNumber: 1,
          createdAt,
          speed: 'normal',
          duration: 90,
          holdMs,
          readyPlayerIds: [] as string[],
          fixtures: [{ id: 'm1', homePlayerId: seatId, awayPlayerId: targetId, homeName: 'A', awayName: 'B', homeGoals: 1, awayGoals: 0, duration: 90, events: [] }],
        },
        created_at: createdAt,
        updated_at: createdAt,
        started_at: createdAt,
        players: base.players.map((player) => ({ ...player, draft_status: 'confirmed', display_name: 'Jogador', formation_id: '4-3-3', average: 80, xi: [], draft_ops: [] })),
      }
    }
    const ready = { body: { action: 'mark_live_ready', ...seat, ...previousBuild }, auth: true }
    const poll = inTheRoom[0]
    const playLive = (liveRoom: ReturnType<typeof liveRoomOf>, requests: { body: Row; auth?: boolean }[], merged = false) => {
      const [, ...steps] = run({
        now,
        user,
        rpc: {
          ...roomRpc(liveRoom.engine_version),
          merge_multiplayer_live_ready: { body: merged ? { ...liveRoom, players: undefined, live_state: { ...liveRoom.live_state, readyPlayerIds: [seatId] } } : null },
        },
        tables: { multiplayer_rooms: [liveRoom] },
        requests: [afterTheStart, ...requests],
      })
      return steps
    }
    const roomReadsOf = (step: StepResult) => step.selects.filter((select) => select.startsWith('multiplayer_rooms:'))
    const onAir = liveRoomOf(PREVIOUS_ENGINE_VERSION, 23_000, 60_000)
    const over = liveRoomOf(PREVIOUS_ENGINE_VERSION, 40_000, 4_000)

    // Before the end of the broadcast, on an instance that never saw the room: the session read.
    const [earlyAlone] = playLive(onAir, [ready])
    expect(earlyAlone.body).toMatchObject({ ok: true, engineVersion: PREVIOUS_ENGINE_VERSION, snapshot: { room: { engine_version: PREVIOUS_ENGINE_VERSION } } })
    expect(roomReadsOf(earlyAlone)).toEqual([expect.stringMatching(/^multiplayer_rooms:\*,/)])
    expect(earlyAlone.rpcCalls.map((call) => call.name)).not.toContain('merge_multiplayer_live_ready')

    // Before the end, after a poll of the same instance: the lean read and the cached snapshot.
    // A ready refused by that lean read (a token that is not the seat's) is about the room too.
    const [polled, earlyCached, refused] = playLive(onAir, [poll, ready, { ...ready, body: { ...ready.body, playerToken: 'another-token' } }])
    expect(polled.body).toMatchObject({ ok: true, engineVersion: PREVIOUS_ENGINE_VERSION })
    expect(earlyCached.body).toMatchObject({ ok: true, engineVersion: PREVIOUS_ENGINE_VERSION, snapshot: { room: { engine_version: PREVIOUS_ENGINE_VERSION } } })
    expect(refused.body).toMatchObject({ ok: false, error: 'player-not-found', engineVersion: PREVIOUS_ENGINE_VERSION })
    for (const step of [earlyCached, refused]) {
      expect(roomReadsOf(step).map(leanRead)).toEqual([true])
      expect(readsTheRoomVersion(step)).toBe(true)
    }

    // After the end of the broadcast the seat is marked: the answer is the merged room.
    const [marked] = playLive(over, [ready], true)
    expect(marked.body).toMatchObject({ ok: true, engineVersion: PREVIOUS_ENGINE_VERSION, snapshot: { room: { engine_version: PREVIOUS_ENGINE_VERSION } } })
    expect(marked.rpcCalls.map((call) => call.name)).toContain('merge_multiplayer_live_ready')
    expect(((marked.body.snapshot as { room: Row }).room.live_state as Row).readyPlayerIds).toEqual([seatId])

    // A tab of the build before goes through the whole round with no update request.
    const answers = [earlyAlone, polled, earlyCached, refused, marked]
    expect(await verdictsOfTheBuildBefore(answers)).toEqual(answers.map(() => null))

    // A room of the current version says the current version on the same answers.
    const current = playLive(liveRoomOf(ENGINE_VERSION, 23_000, 60_000), [ready, poll, ready])
    expect(answersOf(current)).toEqual(['ok', 'ok', 'ok'])
    expect(stamps(current)).toEqual(current.map(() => ENGINE_VERSION))
  })

  it('reads the version of a live draft room with the columns of its own request', () => {
    const [, state] = playRoomOf(PREVIOUS_ENGINE_VERSION, [inTheRoom[5]])
    expect(state.body).toMatchObject({ ok: false, error: 'live-draft-missing', engineVersion: PREVIOUS_ENGINE_VERSION })
    expect(state.selects).toHaveLength(1)
    expect(state.selects[0]).toMatch(/^multiplayer_rooms:id,code,[a-z_,]*\bengine_version\b/)
  })

  it('answers about a room of the current version, a closed room and no room with the version live now', async () => {
    const [, ...current] = playRoomOf(ENGINE_VERSION)
    expect(stamps(current)).toEqual(current.map(() => ENGINE_VERSION))
    // That is an update request for a tab of the build before, in the room too: it cannot play it.
    expect(await verdictsOfTheBuildBefore(current)).toEqual(current.map(() => 'client-behind'))

    // A room older than the two versions this build plays is closed: its version says nothing.
    const [, closed] = playRoomOf(PREVIOUS_ENGINE_VERSION - 1, [inTheRoom[2]])
    expect(closed.body).toMatchObject({ ok: false, error: 'room-engine-version-mismatch', engineVersion: ENGINE_VERSION })

    const [, missing] = run({ now, user, rpc: watchRpc, requests: [afterTheStart, inTheRoom[0]] })
    expect(missing.body).toMatchObject({ ok: false, error: 'room-not-found', engineVersion: ENGINE_VERSION })
  })

  it('says the previous version everywhere before the start', async () => {
    const later = new Date(Date.parse(now) + 86_400_000).toISOString()
    const [started, ...steps] = run({
      now,
      user,
      rpc: { ...roomRpc(PREVIOUS_ENGINE_VERSION), engine_version_starts_at: { body: later } },
      tables: { multiplayer_rooms: [roomOf(PREVIOUS_ENGINE_VERSION)] },
      requests: [afterTheStart, ...inTheRoom, ...outsideARoom],
    })
    expect(started.body).toMatchObject({ ok: true, engineVersion: PREVIOUS_ENGINE_VERSION })
    expect(stamps(steps)).toEqual(steps.map(() => PREVIOUS_ENGINE_VERSION))
    expect(await verdictsOfTheBuildBefore(steps)).toEqual(steps.map(() => null))
  })
})

describe.skipIf(!denoAvailable)('Season 7 competitions: the date and the store binary (Deno)', () => {
  // supabase/functions/_shared/competitionLaunch.ts: a league of engine v8 has no room before v8 is
  // live, and a store app older than the binary that declares it takes no seat in one.
  const patron = { id: userId, paid: true, paid_until: null, patron_until: '2099-01-01T00:00:00Z', display_name: 'Patrono' }
  const createLeagueRoom = { body: { action: 'create_room', competition: 'bundesliga', visibility: 'public', capacity: 18, clientBuildId: CLIENT_BUILD_ID }, auth: true }

  it('refuses a Bundesliga room before engine v8 starts, and logs why', () => {
    const later = new Date(Date.now() + 86_400_000).toISOString()
    const [step] = run({ user, tables: { profiles: [patron] }, rpc: { engine_version_starts_at: { body: later } }, requests: [createLeagueRoom] })
    expect(step.body).toMatchObject({ ok: false, error: 'competition-not-live' })
    expect(step.logs[0]).toMatchObject({ error: 'competition-not-live' })
    // Nothing is written.
    expect(step.calls.filter((call) => call.startsWith('POST /rest/v1/multiplayer_rooms'))).toEqual([])
  })

  it('creates the room for a store app whose binary declares the league before engine v8 starts, on engine v8', () => {
    const later = new Date(Date.now() + 86_400_000).toISOString()
    const from = (extra: Row) => ({ ...createLeagueRoom, body: { ...createLeagueRoom.body, ...extra } })
    const rpc = { engine_version_starts_at: { body: later } }
    for (const clientPlatform of ['ios', 'android']) {
      const [step] = run({ user, tables: { profiles: [patron] }, rpc, requests: [from({ clientPlatform, clientStoreVersion: '1.0.3' })] })
      expect(step.body.error, clientPlatform).not.toBe('competition-not-live')
      const inserts = step.writes.filter((write) => write.table === 'multiplayer_rooms' && write.method === 'POST')
      expect(inserts, clientPlatform).toHaveLength(1)
      expect(inserts[0].body, clientPlatform).toMatchObject({ competition: 'bundesliga', league: 'bundesliga', engine_version: ENGINE_VERSION })
    }
    // The website, an older binary and an app that names no version keep the date.
    for (const extra of [{ clientPlatform: 'web', clientStoreVersion: '1.0.3' }, { clientPlatform: 'ios', clientStoreVersion: '1.0.2' }, { clientPlatform: 'ios' }, { clientStoreVersion: '1.0.3' }]) {
      const [step] = run({ user, tables: { profiles: [patron] }, rpc, requests: [from(extra)] })
      expect(step.body, JSON.stringify(extra)).toMatchObject({ ok: false, error: 'competition-not-live' })
      expect(step.writes.filter((write) => write.table === 'multiplayer_rooms'), JSON.stringify(extra)).toEqual([])
    }
    // A room of a league every binary has still takes the version live now.
    const [older] = run({ user, tables: { profiles: [patron] }, rpc, requests: [{ body: { action: 'create_room', competition: 'worldcup', visibility: 'public', capacity: 8, clientPlatform: 'ios', clientStoreVersion: '1.0.3', clientBuildId: CLIENT_BUILD_ID }, auth: true }] })
    const olderInserts = older.writes.filter((write) => write.table === 'multiplayer_rooms' && write.method === 'POST')
    if (olderInserts.length) expect(olderInserts[0].body).toMatchObject({ engine_version: PREVIOUS_ENGINE_VERSION })
  })

  it('lets the creation go on once engine v8 started', () => {
    const [step] = run({ user, tables: { profiles: [patron] }, rpc: { engine_version_starts_at: { body: STARTED } }, requests: [createLeagueRoom] })
    expect(step.body.error).not.toBe('competition-not-live')
  })

  it('keeps an app of an older binary out of a league room, and lets the website and a current app in', () => {
    const leagueRoom = { ...room(), competition: 'bundesliga', league: 'bundesliga', mode: 'roundRobin' }
    const join = (extra: Row) => ({ body: { action: 'join_room', code: roomCode, clientBuildId: CLIENT_BUILD_ID, ...extra }, auth: true })
    const steps = run({
      user,
      tables: { multiplayer_rooms: [leagueRoom], profiles: [patron] },
      rpc: { engine_version_starts_at: { body: STARTED } },
      requests: [
        join({ clientPlatform: 'ios', clientStoreVersion: '1.0.2' }),
        join({ clientPlatform: 'android' }),
        join({ clientPlatform: 'web' }),
        join({ clientPlatform: 'ios', clientStoreVersion: '1.0.3' }),
      ],
    })
    expect(steps[0].body).toMatchObject({ ok: false, error: 'app-update-required' })
    expect(steps[1].body).toMatchObject({ ok: false, error: 'app-update-required' })
    expect(steps[2].body.error).not.toBe('app-update-required')
    expect(steps[3].body.error).not.toBe('app-update-required')
    // A room of a competition every binary has takes the old app.
    const [old] = run({ user, tables: { multiplayer_rooms: [{ ...room(), league: 'selecoes', mode: 'worldcup' }], profiles: [patron] }, requests: [join({ clientPlatform: 'ios', clientStoreVersion: '1.0.2' })] })
    expect(old.body.error).not.toBe('app-update-required')
  })
})

// The room requests of the launch lock (_shared/multiplayerCreateLock.ts), shared by the two suites
// below. Every run has a fixed clock (`now`), and the two clocks of an account are set against it.
const lockAccount = (fields: Row) => ({ id: userId, display_name: 'Fulano', paid: false, paid_until: null, patron_until: null, ...fields })
const lockCreate = (competition: MultiplayerCompetition) => ({
  body: { action: 'create_room', competition, visibility: 'public', capacity: MULTIPLAYER_ROOM_SIZES[competition][0], clientBuildId: CLIENT_BUILD_ID },
  auth: true,
})
const lockRoomInserts = (step: StepResult) => step.writes.filter((write) => write.method === 'POST' && write.table === 'multiplayer_rooms')
// The answers of each request of an account that asks, at `now`, for every room in `competitions`.
const lockCreateAs = (now: string, profile: Row, competitions: MultiplayerCompetition[], env: Record<string, string> = {}) => run({
  env,
  now,
  user,
  tables: { profiles: [profile] },
  rpc: { engine_version_starts_at: { body: STARTED } },
  requests: competitions.map(lockCreate),
})
// The fake answers the insert with no row, so a creation that passes every gate stops right after it.
const lockOutcome = (step: StepResult) => lockRoomInserts(step).length === 1 ? 'created' : String(step.body.error)

describe.skipIf(!denoAvailable)('Season 7 rooms: only a Patrono creates one, anyone joins (Deno)', () => {
  // In season 7 the lock of the launch is on for the six league rooms and the Copa Sudamericana
  // room. The Libertadores room is not one of them: a member creates it (the suite of the dates,
  // below). Patrono is the shared rule of the billing code, membershipOf(profile).patron in
  // _shared/membership.ts: a Patrono clock in the future on top of an active membership.
  const NOW = SEASON_7_DAY
  const PATRON_ROOMS = multiplayerCreateLockedCompetitions(Date.parse(NOW), 'patron') as MultiplayerCompetition[]
  // The cup a free account cannot host anyway: the member gate answers before the lock.
  const MEMBER_CUPS: MultiplayerCompetition[] = ['sudamericana']
  const future = new Date(Date.parse(NOW) + 30 * 86_400_000).toISOString()
  const past = new Date(Date.parse(NOW) - 3_600_000).toISOString()
  const account = lockAccount
  const create = lockCreate
  const storedRoom = (competition: MultiplayerCompetition, players: Row[]) => ({
    id: roomId, code: roomCode, status: 'lobby', visibility: 'public', engine_version: ENGINE_VERSION, competition, ...multiplayerCompetitionConfig(competition),
    capacity: MULTIPLAYER_ROOM_SIZES[competition][0], settings: {}, creator_auth_user_id: otherUserId, updated_at: new Date().toISOString(), players,
  })
  const seat = (authUserId: string, id: string, slot: number) => ({ id, room_id: roomId, auth_user_id: authUserId, is_cpu: false, draft_status: 'pending', slot_number: slot, display_name: `Seat ${slot}` })
  const roomInserts = lockRoomInserts
  const createAs = (profile: Row, competitions: MultiplayerCompetition[], env: Record<string, string> = {}) => lockCreateAs(NOW, profile, competitions, env)

  it('covers the three European leagues, the three leagues of the Americas and the Copa Sudamericana, and not the Libertadores', () => {
    expect([...PATRON_ROOMS].sort()).toEqual(['argentina', 'bundesliga', 'ligamx', 'ligue1', 'mls', 'seriea', 'sudamericana'])
  })

  it.each([
    ['a member without Patrono', account({ paid: true, paid_until: future })],
    ['a lifetime member without Patrono', account({ paid: true })],
    ['a member whose Patrono expired', account({ paid: true, paid_until: future, patron_until: past })],
    ['a lifetime member whose Patrono expired', account({ paid: true, patron_until: past })],
  ])('refuses %s with patron-required, logs why and writes nothing', (_who, profile) => {
    const steps = createAs(profile, PATRON_ROOMS)
    for (const [index, step] of steps.entries()) {
      expect(step.body, PATRON_ROOMS[index]).toMatchObject({ ok: false, error: 'patron-required' })
      expect(step.logs[0], PATRON_ROOMS[index]).toMatchObject({ action: 'create_room', ok: false, error: 'patron-required' })
      expect(step.writes, PATRON_ROOMS[index]).toEqual([])
    }
  })

  it.each([
    ['a Patrono clock in the future on an expired membership', account({ paid: true, paid_until: past, patron_until: future })],
    ['a Patrono clock in the future on an account that is not paid', account({ paid: false, patron_until: future })],
    ['a free account', account({})],
  ])('refuses %s: Patrono never stands without an active membership', (_who, profile) => {
    const steps = createAs(profile, PATRON_ROOMS)
    for (const [index, step] of steps.entries()) {
      // The Copa Sudamericana is a member cup too, and the member gate answers first.
      const error = MEMBER_CUPS.includes(PATRON_ROOMS[index]) ? 'member-required' : 'patron-required'
      expect(step.body, PATRON_ROOMS[index]).toMatchObject({ ok: false, error })
      expect(step.writes, PATRON_ROOMS[index]).toEqual([])
    }
  })

  it('gives an admin no way around: an admin who is a member without Patrono is refused', () => {
    const adminEnv = { ADMIN_EMAIL: email }
    const adminOnly = { body: { action: 'admin_reset_name', code: roomCode, target_player_id: targetId, clientBuildId: CLIENT_BUILD_ID }, auth: true }
    const steps = run({
      env: adminEnv,
      now: NOW,
      user,
      tables: { profiles: [account({ paid: true, paid_until: future })], multiplayer_rooms: [room()] },
      rpc: { engine_version_starts_at: { body: STARTED } },
      requests: [adminOnly, ...PATRON_ROOMS.map(create)],
    })
    // The account is the admin of this run: the admin-only action lets it in ...
    expect(steps[0].body.error).not.toBe('forbidden')
    const [notAdmin] = run({ user, tables: { multiplayer_rooms: [room()] }, requests: [adminOnly] })
    expect(notAdmin.body).toMatchObject({ ok: false, error: 'forbidden' })
    // ... and the Patrono gate does not.
    for (const [index, step] of steps.slice(1).entries()) {
      expect(step.body, PATRON_ROOMS[index]).toMatchObject({ ok: false, error: 'patron-required' })
      expect(step.writes, PATRON_ROOMS[index]).toEqual([])
    }
  })

  it.each([
    ['an active Patrono', account({ paid: true, paid_until: future, patron_until: future })],
    ['a lifetime member with an active Patrono', account({ paid: true, patron_until: future })],
  ])('creates the room of %s, in every one of the seven competitions', (_who, profile) => {
    for (const competition of PATRON_ROOMS) {
      const mine = seat(userId, seatId, 1)
      const [step] = run({
        now: NOW,
        user,
        tables: { profiles: [profile], multiplayer_rooms: [{ ...storedRoom(competition, [mine]), creator_auth_user_id: userId }] },
        rpc: { engine_version_starts_at: { body: STARTED }, claim_multiplayer_room_seat: { body: mine } },
        inserts: { multiplayer_rooms: { ...storedRoom(competition, []), creator_auth_user_id: userId } },
        requests: [create(competition)],
      })
      expect(step.body, competition).toMatchObject({ ok: true, session: { roomCode, playerId: seatId }, snapshot: { room: { competition } } })
      expect(roomInserts(step), competition).toHaveLength(1)
      expect(roomInserts(step)[0].body, competition).toMatchObject({
        competition,
        ...multiplayerCompetitionConfig(competition),
        capacity: MULTIPLAYER_ROOM_SIZES[competition][0],
        engine_version: ENGINE_VERSION,
        creator_auth_user_id: userId,
        settings: { memberRoom: true },
      })
    }
  })

  it('keeps the member gate of the other rooms as it was: paid, and no end or an end in the future', () => {
    const others: MultiplayerCompetition[] = ['champions', 'worldcup']
    const inserted = (profile: Row) => createAs(profile, others).map(lockOutcome)
    expect(inserted(account({}))).toEqual(['member-required', 'created'])
    expect(inserted(account({ paid: true, paid_until: past }))).toEqual(['member-required', 'created'])
    expect(inserted(account({ paid: false, paid_until: future }))).toEqual(['member-required', 'created'])
    expect(inserted(account({ paid: true }))).toEqual(['created', 'created'])
    expect(inserted(account({ paid: true, paid_until: future }))).toEqual(['created', 'created'])
    // A profile row that does not exist yet is a free account.
    expect(createAs({}, others).map((step) => step.body.error)[0]).toBe('member-required')
  })

  it('lets a free account join by invite: the gate is at the creation only', () => {
    // The Libertadores room too, whoever created it and under whichever rule: a room that a
    // Patrono opened while its launch lock lasted is a room like any other.
    for (const competition of [...PATRON_ROOMS, 'libertadores'] as MultiplayerCompetition[]) {
      const host = seat(otherUserId, targetId, 1)
      const mine = seat(userId, seatId, 2)
      const stored = storedRoom(competition, [host])
      const [step] = run({
        now: NOW,
        user,
        tables: { profiles: [account({})], multiplayer_rooms: [stored] },
        rpc: {
          engine_version_starts_at: { body: STARTED },
          claim_multiplayer_room_seat: { body: mine },
          reconcile_multiplayer_room_presence: { body: stored },
        },
        requests: [{ body: { action: 'join_room', code: roomCode, clientBuildId: CLIENT_BUILD_ID, clientPlatform: 'web' }, auth: true }],
      })
      expect(step.body.error, competition).toBeUndefined()
      expect(step.body, competition).toMatchObject({ ok: true, session: { roomCode, playerId: seatId } })
      // The seat is claimed for a free, non-admin account.
      const claim = step.rpcCalls.find((call) => call.name === 'claim_multiplayer_room_seat')
      expect(claim?.args, competition).toMatchObject({ p_auth_user_id: userId, p_is_member: false, p_is_admin: false })
    }
  })
})

// Name resets (migration 0234): the admin and the chat moderators, with or without a seat in the
// room. The router refuses an ordinary account before it reads the room, and the SQL function
// (supabase/tests/moderation-name-reset.sql) is the authority for everything else.
describe.skipIf(!denoAvailable)('admin_reset_name: admin and chat moderators, seated or watching (Deno)', () => {
  const watcherId = '99999999-9999-4999-8999-999999999999'
  const watcher = { id: watcherId, email: 'watcher@example.com', is_anonymous: false }
  // No playerId and no playerToken: the caller only watches the room.
  const reset = (extra: Row = {}) => ({
    body: { action: 'admin_reset_name', code: roomCode, target_player_id: targetId, clientBuildId: CLIENT_BUILD_ID, ...extra },
    auth: true,
  })
  const resetCalls = (step: StepResult) => step.rpcCalls.filter((call) => call.name === 'moderation_reset_name')
  const moderators = { multiplayer_chat_moderators: [{ auth_user_id: watcherId }] }

  it('refuses an account that is neither the admin nor a moderator, before any room read or write', () => {
    const [step] = run({ user: watcher, tables: { multiplayer_rooms: [room()] }, requests: [reset({ name_kind: 'club_name' })] })
    expect(step.body).toMatchObject({ ok: false, error: 'forbidden' })
    expect(resetCalls(step)).toEqual([])
    expect(step.writes).toEqual([])
    expect(step.calls.some((call) => call.includes('/rest/v1/multiplayer_rooms'))).toBe(false)
    expect(step.logs[0]).toMatchObject({ action: 'admin_reset_name', ok: false, error: 'forbidden' })
  })

  it('lets a moderator who only watches the room reset the name and the club name of a seated player', () => {
    const steps = run({
      user: watcher,
      tables: { ...moderators, multiplayer_rooms: [room()] },
      rpc: { moderation_reset_name: { body: { kind: 'club_name', changed: true } } },
      requests: [reset({ name_kind: 'club_name' }), reset({ name_kind: 'display_name' }), reset()],
    })
    for (const [index, kind] of ['club_name', 'display_name', 'display_name'].entries()) {
      expect(steps[index].body, kind).toMatchObject({ ok: true, snapshot: { room: { code: roomCode } } })
      expect(resetCalls(steps[index]), kind).toEqual([{
        name: 'moderation_reset_name',
        args: {
          p_actor_user_id: watcherId,
          p_actor_is_admin: false,
          p_admin_email: expect.any(String),
          p_kind: kind,
          p_target_user_id: null,
          p_room_id: roomId,
          p_target_player_id: targetId,
        },
      }])
    }
  })

  it('lets the admin reset from a room he only watches, and says so to the SQL function', () => {
    const [step] = run({
      env: { ADMIN_EMAIL: watcher.email },
      user: watcher,
      tables: { multiplayer_rooms: [room()] },
      rpc: { moderation_reset_name: { body: { kind: 'display_name', changed: true, display_name: 'JogadorABC' } } },
      requests: [reset()],
    })
    expect(step.body).toMatchObject({ ok: true, snapshot: { room: { code: roomCode } } })
    expect(resetCalls(step)).toHaveLength(1)
    expect(resetCalls(step)[0].args).toMatchObject({ p_actor_user_id: watcherId, p_actor_is_admin: true, p_admin_email: watcher.email, p_kind: 'display_name' })
  })

  it('answers the refusal of the SQL function as a code, and never its text', () => {
    const refuse = (message: string) => run({
      user: watcher,
      tables: { ...moderators, multiplayer_rooms: [room()] },
      rpc: { moderation_reset_name: { status: 400, body: { message } } },
      requests: [reset()],
    })[0]
    expect(refuse('chat-moderation-protected-target').body).toMatchObject({ ok: false, error: 'chat-moderation-protected-target' })
    expect(refuse('forbidden').body).toMatchObject({ ok: false, error: 'forbidden' })
    expect(refuse('invalid-reset-name-target').body).toMatchObject({ ok: false, error: 'invalid-reset-name-target' })
    expect(refuse('relation "public.profiles" does not exist').body).toMatchObject({ ok: false, error: 'reset-name-failed' })
  })

  it('refuses a kind it does not know and a target that is not a seat id, without calling the SQL function', () => {
    const steps = run({
      user: watcher,
      tables: { ...moderators, multiplayer_rooms: [room()] },
      requests: [reset({ name_kind: 'nickname' }), reset({ target_player_id: 'not-a-seat' })],
    })
    for (const step of steps) {
      expect(step.body).toMatchObject({ ok: false, error: 'invalid-reset-name' })
      expect(resetCalls(step)).toEqual([])
    }
  })
})

// The author of a chat message (migration 0237). A message points at its seat row (player_id), and
// the lobby gives the row of a player who left to the next one (claim_multiplayer_room_seat): the
// account that wrote a message is the one stored with it, never the one that holds the row now.
// Here A wrote in the row that the other user holds now.
describe.skipIf(!denoAvailable)('The author of a chat message is the account stored with it (Deno)', () => {
  const authorId = '77777777-7777-4777-8777-777777777777'
  // The public key of an account: what a seat carries as user_key (publicUserKey of the router).
  const userKeyOf = (authUserId: string) => createHash('sha256').update(`38-0:moderation:${authUserId}`).digest('hex')
  const message = <T extends Row>(extra: T) => ({
    room_id: roomId,
    player_id: targetId,
    display_name: 'Autora A',
    is_member: false,
    body: 'written by A',
    created_at: '2026-11-25T07:02:39.000Z',
    ...extra,
  })
  const writtenByA = message({ id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', author_auth_user_id: authorId })
  const unknownAuthor = message({ id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', author_auth_user_id: null, body: 'from before the author was stored', created_at: '2026-11-25T07:00:00.000Z' })
  const byTheOccupant = message({ id: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc', author_auth_user_id: otherUserId, display_name: 'Ocupante B', body: 'written by B', created_at: '2026-11-25T07:03:00.000Z' })
  const seat = { code: roomCode, playerId: seatId, playerToken: seatToken, clientBuildId: CLIENT_BUILD_ID }
  const reportOf = (step: StepResult) => step.writes.filter((write) => write.table === 'multiplayer_chat_reports')

  it('list_chat and send_chat answer the author of each message as a public key, and never the account id', () => {
    const [list, sent] = run({
      user,
      tables: { multiplayer_rooms: [room()], multiplayer_chat_messages: [byTheOccupant, writtenByA, unknownAuthor] },
      rpc: { multiplayer_chat_send: { body: { message: message({ id: 'dddddddd-dddd-4ddd-8ddd-dddddddddddd', player_id: seatId, author_auth_user_id: userId, body: chatText }) } } },
      requests: [
        { body: { action: 'list_chat', ...seat }, auth: true },
        { body: { action: 'send_chat', ...seat, body: chatText }, auth: true },
      ],
    })
    expect(list.body).toMatchObject({ ok: true })
    const listed = (list.body.messages as Row[]).map((item) => [item.body, item.player_id, item.author_user_key])
    expect(listed).toEqual([
      ['from before the author was stored', targetId, null],
      ['written by A', targetId, userKeyOf(authorId)],
      ['written by B', targetId, userKeyOf(otherUserId)],
    ])
    expect(sent.body).toMatchObject({ ok: true, messages: [{ player_id: seatId, author_user_key: userKeyOf(userId) }] })
    for (const step of [list, sent]) {
      const answer = JSON.stringify(step.body)
      for (const accountId of [authorId, otherUserId, userId]) expect(answer, accountId).not.toContain(accountId)
      expect(answer).not.toContain('author_auth_user_id')
    }
  })

  it('reports a message under the account that wrote it, not the one that holds its seat row now', () => {
    const report = (target: Row) => run({
      user,
      tables: { multiplayer_rooms: [room()], multiplayer_chat_messages: [target] },
      requests: [{ body: { action: 'report_chat_message', code: roomCode, message_id: target.id, reason: 'harassment', clientBuildId: CLIENT_BUILD_ID }, auth: true }],
    })[0]

    const step = report(writtenByA)
    expect(step.body).toMatchObject({ ok: true })
    expect(reportOf(step)).toHaveLength(1)
    expect(reportOf(step)[0].body).toMatchObject({
      reporter_auth_user_id: userId,
      message_id: writtenByA.id,
      author_auth_user_id: authorId,
      author_player_id: targetId,
      author_name: 'Autora A',
      body: 'written by A',
      reason: 'harassment',
    })
    // The seat row is not asked who wrote the message.
    expect(step.selects.filter((select) => select.startsWith('multiplayer_players:'))).toEqual([])

    // A message from before the author was stored: the report has no account, never the occupant's.
    const unknown = report(unknownAuthor)
    expect(unknown.body).toMatchObject({ ok: true })
    expect(reportOf(unknown)).toHaveLength(1)
    expect(reportOf(unknown)[0].body).toMatchObject({ author_auth_user_id: null, author_player_id: targetId, author_name: 'Autora A' })
    expect(JSON.stringify(reportOf(unknown)[0].body)).not.toContain(otherUserId)
  })

  // The sheet of a player says which account it was opened for (target_user_key). When the seat
  // row went to another account since the screen read it, the action is refused.
  describe('a moderation action on a seat that went to another account', () => {
    const watcherId = '99999999-9999-4999-8999-999999999999'
    const watcher = { id: watcherId, email: 'watcher@example.com', is_anonymous: false }
    const moderators = { multiplayer_chat_moderators: [{ auth_user_id: watcherId }] }
    const reset = (extra: Row) => ({
      body: { action: 'admin_reset_name', code: roomCode, target_player_id: targetId, name_kind: 'display_name', clientBuildId: CLIENT_BUILD_ID, ...extra },
      auth: true,
    })
    const ban = (extra: Row) => ({
      body: { action: 'admin_chat_ban', ...seat, target_player_id: targetId, ban_hours: 24, ...extra },
      auth: true,
    })
    const rpcNames = (step: StepResult) => step.rpcCalls.map((call) => call.name)

    it('admin_reset_name: refused for the account that left, applied for the one that holds the seat', () => {
      const [stale, current, olderClient] = run({
        user: watcher,
        tables: { ...moderators, multiplayer_rooms: [room()] },
        rpc: { moderation_reset_name: { body: { kind: 'display_name', changed: true, display_name: 'JogadorABC' } } },
        requests: [
          reset({ target_user_key: userKeyOf(authorId) }),
          reset({ target_user_key: userKeyOf(otherUserId) }),
          reset({}),
        ],
      })
      expect(stale.body).toMatchObject({ ok: false, error: 'invalid-reset-name-target' })
      expect(rpcNames(stale)).not.toContain('moderation_reset_name')
      expect(stale.writes).toEqual([])
      expect(current.body).toMatchObject({ ok: true })
      expect(rpcNames(current)).toContain('moderation_reset_name')
      // A client from before the key is not checked: the reset acts on the seat, as it did.
      expect(olderClient.body).toMatchObject({ ok: true })
      expect(rpcNames(olderClient)).toContain('moderation_reset_name')
    })

    it('admin_chat_ban of a moderator: refused for the account that left, applied for the one that holds the seat', () => {
      const [stale, current] = run({
        user,
        tables: { multiplayer_chat_moderators: [{ auth_user_id: userId }], multiplayer_rooms: [room()] },
        rpc: { multiplayer_chat_moderator_ban: { body: { banned_until: '2026-11-26T07:06:00.000Z' } } },
        requests: [ban({ target_user_key: userKeyOf(authorId) }), ban({ target_user_key: userKeyOf(otherUserId) })],
      })
      expect(stale.body).toMatchObject({ ok: false, error: 'invalid-chat-ban-target' })
      expect(rpcNames(stale)).not.toContain('multiplayer_chat_moderator_ban')
      expect(stale.writes).toEqual([])
      expect(current.body).toMatchObject({ ok: true })
      expect(rpcNames(current)).toContain('multiplayer_chat_moderator_ban')
    })

    it('admin_chat_ban of the admin: refused for the account that left, written for the one that holds the seat', () => {
      const bans = (step: StepResult) => step.writes.filter((write) => write.table === 'multiplayer_chat_bans')
      const [stale, current] = run({
        env: { ADMIN_EMAIL: email },
        user,
        tables: { multiplayer_rooms: [room()] },
        requests: [ban({ target_user_key: userKeyOf(authorId) }), ban({ target_user_key: userKeyOf(otherUserId) })],
      })
      expect(stale.body).toMatchObject({ ok: false, error: 'invalid-chat-ban-target' })
      expect(bans(stale)).toEqual([])
      expect(current.body).toMatchObject({ ok: true })
      expect(bans(current)).toHaveLength(1)
      expect(bans(current)[0].body).toMatchObject({ auth_user_id: otherUserId })
    })
  })
})

describe.skipIf(!denoAvailable)('The launch lock on the creation of a room starts and ends by the date (Deno)', () => {
  // _shared/multiplayerCreateLock.ts. The router reads its own clock, which each run fixes: the day
  // before season 7, a day of season 7, a day of season 8, and the two boundaries to the millisecond.
  const SEASON_7 = multiplayerSeasonStartMs(7) as number
  const SEASON_8 = multiplayerSeasonStartMs(8) as number
  const iso = (ms: number) => new Date(ms).toISOString()
  const LEAGUE_ROOMS: MultiplayerCompetition[] = ['bundesliga', 'seriea', 'ligue1', 'ligamx', 'argentina', 'mls']
  // The two clocks never end inside the test: only the moment of the request changes.
  const free = lockAccount({})
  const member = lockAccount({ paid: true, paid_until: '2099-01-01T00:00:00Z' })
  const patron = lockAccount({ paid: true, paid_until: '2099-01-01T00:00:00Z', patron_until: '2099-01-01T00:00:00Z' })
  const outcomes = (now: string, profile: Row, competitions: MultiplayerCompetition[]) => lockCreateAs(now, profile, competitions).map(lockOutcome)

  it('reads the two dates from the season calendar', () => {
    expect(iso(SEASON_7)).toBe('2026-11-30T03:00:00.000Z')
    expect(iso(SEASON_8)).toBe('2026-12-21T03:00:00.000Z')
  })

  // Owner's decision of 2026-11-30: the Libertadores is a member room in season 7 too. It had a row
  // of the lock for season 7; the member gate of createRoom, which the lock never changed, is its
  // only gate now.
  const MOMENTS = [SEASON_7_EVE, iso(SEASON_7 - 1), iso(SEASON_7), SEASON_7_DAY, iso(SEASON_8 - 1), iso(SEASON_8), SEASON_8_DAY]

  it('Libertadores in the middle of season 7: a free account is refused with member-required, a member and a Patrono create the room', () => {
    expect(Date.parse(SEASON_7_DAY)).toBeGreaterThan(SEASON_7)
    expect(Date.parse(SEASON_7_DAY)).toBeLessThan(SEASON_8)
    const room: MultiplayerCompetition[] = ['libertadores']
    const [refused] = lockCreateAs(SEASON_7_DAY, free, room)
    expect(refused.body).toMatchObject({ ok: false, error: 'member-required' })
    expect(refused.logs[0]).toMatchObject({ action: 'create_room', ok: false, error: 'member-required' })
    expect(refused.writes).toEqual([])
    for (const [who, profile] of [['member', member], ['patron', patron]] as const) {
      const [step] = lockCreateAs(SEASON_7_DAY, profile, room)
      expect(step.body.error, who).not.toBe('patron-required')
      expect(step.body.error, who).not.toBe('member-required')
      expect(lockRoomInserts(step), who).toHaveLength(1)
      expect(lockRoomInserts(step)[0].body, who).toMatchObject({
        competition: 'libertadores', ...multiplayerCompetitionConfig('libertadores'), capacity: 32, engine_version: ENGINE_VERSION,
        creator_auth_user_id: userId, settings: { memberRoom: true },
      })
    }
    // A member whose membership ended is a free account; a Patrono clock alone creates nothing.
    const past = new Date(Date.parse(SEASON_7_DAY) - 3_600_000).toISOString()
    expect(outcomes(SEASON_7_DAY, lockAccount({ paid: true, paid_until: past }), room)).toEqual(['member-required'])
    expect(outcomes(SEASON_7_DAY, lockAccount({ paid: false, patron_until: '2099-01-01T00:00:00Z' }), room)).toEqual(['member-required'])
  })

  it('Libertadores: the same answer before, at and after the borders of seasons 7 and 8', () => {
    const room: MultiplayerCompetition[] = ['libertadores']
    for (const now of MOMENTS) {
      expect(outcomes(now, member, room), `member at ${now}`).toEqual(['created'])
      expect(outcomes(now, patron, room), `patron at ${now}`).toEqual(['created'])
      expect(outcomes(now, free, room), `free at ${now}`).toEqual(['member-required'])
    }
  })

  it('logs the refusal of season 7 and writes nothing', () => {
    const [step] = lockCreateAs(SEASON_7_DAY, member, ['sudamericana'])
    expect(step.body).toMatchObject({ ok: false, error: 'patron-required' })
    expect(step.logs[0]).toMatchObject({ action: 'create_room', ok: false, error: 'patron-required' })
    expect(step.writes).toEqual([])
  })

  it('the competitions that arrive with season 7 follow the normal rule from season 8 on', () => {
    for (const now of [SEASON_7_DAY, iso(SEASON_8 - 1)]) {
      expect(outcomes(now, member, [...LEAGUE_ROOMS, 'sudamericana']), now).toEqual(Array(7).fill('patron-required'))
      expect(outcomes(now, free, [...LEAGUE_ROOMS, 'sudamericana']), now).toEqual([...Array(6).fill('patron-required'), 'member-required'])
    }
    for (const now of [iso(SEASON_8), SEASON_8_DAY]) {
      // A league room is free to create, as the Brasileirão and the Premier League rooms; the Copa
      // Sudamericana is a member cup, as the Libertadores.
      expect(outcomes(now, free, [...LEAGUE_ROOMS, 'sudamericana']), now).toEqual([...Array(6).fill('created'), 'member-required'])
      expect(outcomes(now, member, [...LEAGUE_ROOMS, 'sudamericana']), now).toEqual(Array(7).fill('created'))
      expect(outcomes(now, patron, [...LEAGUE_ROOMS, 'sudamericana']), now).toEqual(Array(7).fill('created'))
    }
  })

  it('changes no competition outside the table, at any of the three moments', () => {
    const locked = new Set([...LEAGUE_ROOMS, 'sudamericana'])
    const others = (Object.keys(MULTIPLAYER_ROOM_SIZES) as MultiplayerCompetition[]).filter((competition) => competition !== 'weekend' && !locked.has(competition))
    expect(others).toEqual(['worldcup', 'worldcup2026', 'brasileirao', 'brasileirao_knockout', 'copadobrasil', 'brasileirao2026', 'english', 'champions', 'libertadores', 'euro', 'copaamerica', 'clubworldcup'])
    const memberCups = new Set<MultiplayerCompetition>(['brasileirao2026', 'champions', 'libertadores', 'euro', 'copaamerica', 'clubworldcup'])
    for (const now of [SEASON_7_EVE, SEASON_7_DAY, SEASON_8_DAY]) {
      expect(outcomes(now, free, others), `free at ${now}`).toEqual(others.map((competition) => memberCups.has(competition) ? 'member-required' : 'created'))
      expect(outcomes(now, member, others), `member at ${now}`).toEqual(others.map(() => 'created'))
      expect(outcomes(now, patron, others), `patron at ${now}`).toEqual(others.map(() => 'created'))
    }
  })

  it('leaves the Arena to everyone: a free account opens the Libertadores room of the day in season 7', () => {
    // 2026-12-01, 12h30 in Brasília: a day of season 7 whose Arena plays the Libertadores, inside a window.
    const now = '2026-12-01T15:30:00.000Z'
    expect(Date.parse(now)).toBeGreaterThan(SEASON_7)
    expect(Date.parse(now)).toBeLessThan(SEASON_8)
    expect(multiplayerDailyChallenge(Date.parse(now)).competition).toBe('libertadores')
    expect(isMultiplayerDailyWindowOpen(Date.parse(now))).toBe(true)
    for (const request of [
      { body: { action: 'enter_daily', clientBuildId: CLIENT_BUILD_ID }, auth: true },
      { body: { action: 'create_room', dailyChallenge: true, clientBuildId: CLIENT_BUILD_ID }, auth: true },
    ]) {
      // No Arena room is forming: the entry opens one.
      const rpc = { engine_version_starts_at: { body: STARTED }, list_public_multiplayer_rooms: { body: { rooms: [], activeRooms: [] } } }
      const [step] = run({ now, user, tables: { profiles: [free] }, rpc, requests: [request] })
      expect(step.body.error, request.body.action).not.toBe('patron-required')
      expect(step.body.error, request.body.action).not.toBe('member-required')
      expect(lockRoomInserts(step), request.body.action).toHaveLength(1)
      expect(lockRoomInserts(step)[0].body, request.body.action).toMatchObject({ competition: 'libertadores', visibility: 'public', settings: { dailyChallenge: { key: 'multi-daily:2026-12-01' } } })
    }
    // The same request without the Arena flag is a custom room, and the member gate answers.
    const [custom] = run({ now, user, tables: { profiles: [free] }, rpc: { engine_version_starts_at: { body: STARTED } }, requests: [lockCreate('libertadores')] })
    expect(custom.body).toMatchObject({ ok: false, error: 'member-required' })
    expect(custom.writes).toEqual([])
  })

  it('takes neither the moment nor the tier from the request', () => {
    // A forged request names a moment after the lock and a Patrono in every field it could try.
    const forged = {
      now: SEASON_8_DAY, serverTime: SEASON_8_DAY, clientTime: SEASON_8_DAY, createdAt: SEASON_8_DAY, season: 8, seasonNumber: 8,
      isPatron: true, is_patron: true, patron: true, patron_until: '2099-01-01T00:00:00Z', isMember: true, is_member: true, tier: 'patron', minTier: 'member',
      identity: { isMember: true, isPatron: true }, settings: { memberRoom: true, patronRoom: true }, createLock: null, locks: [],
    }
    const run7 = (profile: Row, competition: MultiplayerCompetition) => run({
      now: SEASON_7_DAY, user, tables: { profiles: [profile] }, rpc: { engine_version_starts_at: { body: STARTED } },
      requests: [{ body: { ...lockCreate(competition).body, ...forged }, auth: true }],
    })[0]
    // The launch lock: a member is not a Patrono, whatever the request says.
    const locked = run7(member, 'sudamericana')
    expect(locked.body).toMatchObject({ ok: false, error: 'patron-required' })
    expect(locked.writes).toEqual([])
    // The member gate of the Libertadores: a free account is not a member, whatever the request says.
    const libertadores = run7(free, 'libertadores')
    expect(libertadores.body).toMatchObject({ ok: false, error: 'member-required' })
    expect(libertadores.writes).toEqual([])
  })

  it('asks for an account: a request with no session creates nothing', () => {
    const [step] = run({ now: SEASON_7_DAY, user: null, tables: { profiles: [patron] }, rpc: { engine_version_starts_at: { body: STARTED } }, requests: [{ ...lockCreate('libertadores'), auth: false }] })
    expect(step.body.ok).toBe(false)
    expect(step.writes).toEqual([])
  })
})

describe.skipIf(!denoAvailable)('Weekend rotation draw (Deno)', () => {
  it('draws every new Weekend room on the server; the request cannot pick the draft, the pool or the format', () => {
    // A forged request names one combination in every field it could try.
    const forged = {
      p_rotation: { draftKind: 'live', pool: 'clubs', format: 'league16' },
      rotation: { draftKind: 'live', pool: 'clubs', format: 'league16' },
      draftKind: 'live', pool: 'clubs', format: 'league16', weekendFormat: 'league16',
      settings: { weekendRotation: 1, draftKind: 'live', pool: 'clubs', format: 'league16' },
      p_live_draft: false, p_groups: false, p_user_id: otherUserId,
    }
    const steps = run({ user, rpc: watchRpc, requests: Array.from({ length: 40 }, () => enterWeekend(forged)) })
    const draws = steps.map((step) => {
      expect(step.body).toMatchObject({ ok: true, weekendWatchCode: 'WATCH1' })
      const calls = weekendRpcArgs(step)
      expect(calls).toHaveLength(1)
      return calls[0].p_rotation as Row
    })
    for (const draw of draws) {
      expect(Object.keys(draw).sort()).toEqual(['draftKind', 'format', 'pool'])
      expect(WEEKEND_DRAFTS).toContain(`${draw.draftKind}:${draw.pool}`)
      expect(WEEKEND_FORMATS).toContain(draw.format)
    }
    // 40 independent draws: the chance that all formats (or all drafts) match is 4 * 4^-40.
    expect(new Set(draws.map((draw) => draw.format)).size).toBeGreaterThan(1)
    expect(new Set(draws.map((draw) => `${draw.draftKind}:${draw.pool}`)).size).toBeGreaterThan(1)
    // Every other argument comes from the server as well.
    for (const step of steps) {
      expect(weekendRpcArgs(step)[0]).toMatchObject({ p_user_id: userId, p_live_draft: true, p_groups: true, p_engine_version: ENGINE_VERSION })
    }
  })

  it('sends a client without the rotation formats to the update prompt before any write', () => {
    const [step] = run({ user, rpc: watchRpc, requests: [enterWeekend({ weekendRotation: undefined })] })
    // Same answer as the live draft and group gates: the client opens its update prompt.
    expect(step.body).toMatchObject({ ok: false, error: 'client-build-stale' })
    expect(weekendRpcArgs(step)).toEqual([])
  })

  it('keeps the live draft out of the draw when WEEKEND_LIVE_DRAFT=0', () => {
    const steps = run({ env: { WEEKEND_LIVE_DRAFT: '0' }, user, rpc: watchRpc, requests: Array.from({ length: 30 }, () => enterWeekend()) })
    for (const step of steps) {
      const [args] = weekendRpcArgs(step)
      expect(args.p_live_draft).toBe(false)
      expect((args.p_rotation as Row).draftKind).toBe('classic')
    }
  })

  it('WEEKEND_ROTATION=0 calls the 0162 queue without a draw and reports the rotation off', () => {
    const steps = run({
      env: { WEEKEND_ROTATION: '0' },
      user,
      rpc: watchRpc,
      // The previous client (no weekendRotation) still enters.
      requests: [enterWeekend({ weekendRotation: undefined }), { body: { action: 'weekend_status' } }],
    })
    expect(steps[0].body).toMatchObject({ ok: true, weekendWatchCode: 'WATCH1' })
    const [args] = weekendRpcArgs(steps[0])
    expect(Object.keys(args).sort()).toEqual(['p_display_name', 'p_engine_version', 'p_groups', 'p_is_admin', 'p_is_member', 'p_live_draft', 'p_token_hash', 'p_user_id'])
    expect(steps[1].body).toMatchObject({ ok: true, weekendRotation: false, weekendLiveDraft: true })
  })

  it('sends the configuration of the edition on weekend_status (FdS edição Black, 0180; member Pix, 0193), never its draw', () => {
    const now = Date.now()
    const opened = new Date(now - 3_600_000).toISOString()
    const black = { id: 'weekend-20261127', starts_at: opened, ends_at: new Date(now + 86_400_000).toISOString(), patron_cutoff_at: opened, points_multiplier: 2, multiplier_starts_at: opened, champion_pix_brl: 100, champion_member_pix_brl: 25, edition_theme: 'black', settled_at: null }
    const [status] = run({ tables: { weekend_league_events: [black] }, requests: [{ body: { action: 'weekend_status' } }] })
    expect(status.body.event).toMatchObject({ id: 'weekend-20261127', points_multiplier: 2, multiplier_starts_at: opened, champion_pix_brl: 100, champion_member_pix_brl: 25, edition_theme: 'black' })
    const columns = status.selects.find((select) => select.startsWith('weekend_league_events:'))?.split(':')[1].split(',') ?? []
    expect(columns).toEqual(expect.arrayContaining(['id', 'starts_at', 'ends_at', 'patron_cutoff_at', 'points_multiplier', 'multiplier_starts_at', 'champion_pix_brl', 'champion_member_pix_brl', 'edition_theme', 'settled_at']))
    expect(columns).not.toContain('rotation_draw')
  })

  it('reports the rotation and its live draft on weekend_status', () => {
    const [on] = run({ requests: [{ body: { action: 'weekend_status' } }] })
    expect(on.body).toMatchObject({ ok: true, weekendRotation: true, weekendLiveDraft: true })
    const [classicOnly] = run({ env: { WEEKEND_LIVE_DRAFT: '0' }, requests: [{ body: { action: 'weekend_status' } }] })
    expect(classicOnly.body).toMatchObject({ ok: true, weekendRotation: true, weekendLiveDraft: false })
  })

  it('reads the ranking of weekend_status from the cached RPC, and the live one only when the cached RPC does not exist yet', () => {
    const now = Date.now()
    const edition = { id: 'weekend-20261113', starts_at: new Date(now - 7 * 86_400_000).toISOString(), ends_at: new Date(now - 4 * 86_400_000).toISOString(), patron_cutoff_at: null, points_multiplier: 1, multiplier_starts_at: null, champion_pix_brl: 25, champion_member_pix_brl: 25, edition_theme: null, settled_at: new Date(now - 4 * 86_400_000).toISOString() }
    const status = { body: { action: 'weekend_status' } }
    const rankingReads = (step: StepResult) => step.rpcCalls.filter((call) => call.name.startsWith('weekend_league_ranking')).map((call) => call.name)
    const cachedRows = [{ rank: 1, user_id: userId, display_name: 'Campeão', total_points: 120 }]
    const liveRows = [{ rank: 1, user_id: userId, display_name: 'Campeão', total_points: 121 }]

    const [cached] = run({
      tables: { weekend_league_events: [edition] },
      rpc: { weekend_league_ranking_cached: { body: cachedRows }, weekend_league_ranking: { body: liveRows } },
      requests: [status],
    })
    expect(cached.body).toMatchObject({ ok: true, ranking: cachedRows })
    expect(rankingReads(cached)).toEqual(['weekend_league_ranking_cached'])
    expect(cached.rpcCalls.find((call) => call.name === 'weekend_league_ranking_cached')?.args).toEqual({ p_event_id: 'weekend-20261113' })

    // The function can be deployed before the migration: PostgREST then knows no such RPC.
    const [before] = run({
      tables: { weekend_league_events: [edition] },
      rpc: {
        weekend_league_ranking_cached: { status: 404, body: { code: 'PGRST202', message: 'Could not find the function public.weekend_league_ranking_cached(p_event_id) in the schema cache' } },
        weekend_league_ranking: { body: liveRows },
      },
      requests: [status],
    })
    expect(before.body).toMatchObject({ ok: true, ranking: liveRows })
    expect(rankingReads(before)).toEqual(['weekend_league_ranking_cached', 'weekend_league_ranking'])

    // Any other failure of the cached RPC is an error: the live ranking is not a way around it.
    const [failed] = run({
      tables: { weekend_league_events: [edition] },
      rpc: {
        weekend_league_ranking_cached: { status: 500, body: { code: '57014', message: 'canceling statement due to statement timeout' } },
        weekend_league_ranking: { body: liveRows },
      },
      requests: [status],
    })
    expect(failed.body).toMatchObject({ ok: false })
    expect(rankingReads(failed)).toEqual(['weekend_league_ranking_cached'])
  })

  it('shows the stored draw of a forming Weekend room in the public listing, and only a valid one', () => {
    const summary = (id: string, competition = 'weekend') => ({ room: { id, code: id.slice(0, 6).toUpperCase(), competition, status: 'lobby', capacity: 16, settings: {} }, onlineHumans: 3 })
    const steps = run({
      rpc: {
        list_public_multiplayer_rooms: { body: { rooms: [summary('room-drawn'), summary('room-forged'), summary('room-legacy'), summary('room-cup', 'worldcup')], activeRooms: [] } },
      },
      tables: {
        // The aliased columns of addLiveDraftFlags' select.
        multiplayer_rooms: [
          { id: 'room-drawn', capacity: 16, competition: 'weekend', live_draft: null, weekend_rotation: 1, draft_kind: 'classic', pool: 'nations', format: 'knockout16' },
          { id: 'room-forged', capacity: 16, competition: 'weekend', live_draft: null, weekend_rotation: 1, draft_kind: 'live', pool: 'clubs', format: 'knockout16' },
          { id: 'room-legacy', capacity: 16, competition: 'weekend', live_draft: '1', weekend_rotation: null, draft_kind: null, pool: null, format: null },
        ],
      },
      requests: [{ body: { action: 'list_public' } }],
    })
    const rooms = steps[0].body.rooms as { room: { id: string; settings: Row } }[]
    const settings = Object.fromEntries(rooms.map((entry) => [entry.room.id, entry.room.settings]))
    expect(settings['room-drawn']).toEqual({ weekendRotation: 1, draftKind: 'classic', pool: 'nations', format: 'knockout16' })
    // Not a drawable combination: the listing shows no mode.
    expect(settings['room-forged']).toEqual({})
    expect(settings['room-legacy']).toEqual({ liveDraft: 1 })
    expect(settings['room-cup']).toEqual({})
  })
})

// Use the actual Storage export, not a full display squad: the catalog hash pins the exact replay
// projection. The draft trace below still uses the client's bundled squads independently.
const legacyBrasileiraoPath = catalogPoolRef('multi-brasileirao', LEGACY_CATALOG_REVISION)!.path
let exportedBrasileirao: string | undefined
function writeBrasileiraoReplayPool(dir: string): string {
  if (!exportedBrasileirao) {
    execFileSync(process.execPath, ['scripts/build-engine-bundle.mjs', '--skip-engine', '--export-replay-pools',
      '--engine-version=8', `--out-dir=${dir}`], { stdio: 'pipe' })
    exportedBrasileirao = readFileSync(join(dir, 'v8/multi-brasileirao.json'), 'utf8')
  }
  const path = join(dir, 'pool.json')
  writeFileSync(path, exportedBrasileirao)
  return path
}

// An import map that serves other source text for some modules of the function (repo path -> text),
// the code of the repo unchanged: B allocated by the release gate, or the manifest of another build.
function fixtureImportMap(dir: string, name: string, replacements: Record<string, string>): string {
  const base = JSON.parse(readFileSync(join(root, 'scripts/deno-import-map.json'), 'utf8')) as { imports: Record<string, string> }
  const imports = { ...base.imports }
  for (const [path, source] of Object.entries(replacements)) {
    const file = join(dir, `${name}-${path.replace(/[^a-z0-9]+/gi, '-')}.ts`)
    writeFileSync(file, source)
    imports[pathToFileURL(join(root, path)).href] = pathToFileURL(file).href
  }
  const mapPath = join(dir, `${name}-import-map.json`)
  writeFileSync(mapPath, JSON.stringify({ imports }))
  return mapPath
}
const ADMISSION_MODULE = 'src/data/catalogAdmission.ts'
const POSITION_MANIFEST_MODULE = 'supabase/functions/_shared/positionCatalogV8.generated.ts'
// The release gates of src/data/catalogAdmission.ts with other rows for new rooms (solo keeps A).
function admissionImportMap(dir: string, name: string, rooms: Record<string, unknown>): string {
  return fixtureImportMap(dir, name, {
    [ADMISSION_MODULE]: [
      'export const NEW_SOLO_CATALOG_REVISIONS = {}',
      `export const NEW_ROOM_CATALOG_REVISIONS = ${JSON.stringify(rooms)}`,
      '',
    ].join('\n'),
  })
}
// The B export of this tree (the six registered room objects), as `--positions-catalog` writes it.
function exportPositionCatalog(dir: string): string {
  const out = join(dir, 'positions')
  execFileSync(process.execPath, ['scripts/build-engine-bundle.mjs', '--skip-engine', '--export-replay-pools', '--positions-catalog', `--out-dir=${out}`], { stdio: 'pipe' })
  return out
}
// The export of one catalog revision of this tree (its registered objects), as
// `--catalog-revision=<revision>` writes it; the script refuses content that is not the manifest's.
function exportCatalogRevision(dir: string, revision: string): string {
  const out = join(dir, `revision-${revision}`)
  execFileSync(process.execPath, ['scripts/build-engine-bundle.mjs', '--skip-engine', '--export-replay-pools', `--catalog-revision=${revision}`, `--out-dir=${out}`], { stdio: 'pipe' })
  return out
}
// The squads of one group of an exported object, as the server reads them.
function exportedSquads(file: string, key: string) {
  return (JSON.parse(readFileSync(file, 'utf8')) as { pools: Record<string, Parameters<typeof startDraft>[0]> }).pools[key]
}
// A greedy honest draft of one seat: the first eligible player of each offer, in its first slot.
function greedyDraft(squads: Parameters<typeof startDraft>[0], roomSeed: number, slot: number, catalogRevision?: string) {
  const formation = FORMATIONS.find((item) => item.id === '4-3-3')!
  const budget = rerollBudget(false, false)
  let draft = startDraft(squads, formation, mulberry32(deriveMultiplayerDraftSeed(roomSeed, slot)), budget.total, false, potPicksFor('roundRobin'), budget.adGated, 8, catalogRevision)
  const ops: MultiplayerDraftTraceOp[] = []
  while (!isDraftDone(draft)) {
    const option = draft.current.players
      .map((candidate, index) => ({ candidate, index, slots: eligibleSlotsFor(candidate, draft) }))
      .find((entry) => entry.slots.length > 0)
    if (!option) throw new Error('test draft has no eligible player')
    ops.push(['p', option.index, option.slots[0]])
    draft = pickPlayer(draft, option.candidate, option.slots[0])
  }
  const xi = draft.picks.map((pick, index) => ({ pos: formation.slots[index].pos, name: pick!.name, overall: pick!.overall }))
  return { ops, xi }
}
// The XI the same pick ops give on another pool, or null when an op is not legal there.
function replayPickOps(squads: Parameters<typeof startDraft>[0], roomSeed: number, slot: number, ops: MultiplayerDraftTraceOp[], catalogRevision?: string) {
  const formation = FORMATIONS.find((item) => item.id === '4-3-3')!
  const budget = rerollBudget(false, false)
  let draft = startDraft(squads, formation, mulberry32(deriveMultiplayerDraftSeed(roomSeed, slot)), budget.total, false, potPicksFor('roundRobin'), budget.adGated, 8, catalogRevision)
  for (const op of ops) {
    if (op[0] !== 'p' || isDraftDone(draft)) return null
    const candidate = draft.current.players[op[1]]
    if (!candidate || !eligibleSlotsFor(candidate, draft).includes(op[2])) return null
    draft = pickPlayer(draft, candidate, op[2])
  }
  return isDraftDone(draft) ? draft.picks.map((pick, index) => ({ pos: formation.slots[index].pos, name: pick!.name, overall: pick!.overall })) : null
}

describe.skipIf(!denoAvailable)('the replay pool of a room (Deno)', () => {
  const capacity = 20
  const roomSeed = 654321
  const otherSeatId = '66666666-6666-4666-8666-666666666666'
  let dir = ''
  let poolFile = ''
  let partlessPoolFile = ''
  let previousPoolFile = ''
  let poolHash = ''
  let ops: MultiplayerDraftTraceOp[] = []
  let xi: { pos: string; name: string; overall: number }[] = []
  // The same seat's draft by a player who moved his signings around ("drag to swap").
  let movedOps: MultiplayerDraftTraceOp[] = []
  let movedXI: { pos: string; name: string; overall: number }[] = []
  // A hash of no file here: the pool of a room started before a replay-pools upload.
  const otherPoolHash = 'f'.repeat(64)
  const sha256 = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex')

  beforeAll(async () => {
    await loadPool('brasileirao', false, ENGINE_VERSION)
    const pool = getPool('brasileirao', false, ENGINE_VERSION)
    dir = mkdtempSync(join(tmpdir(), 'mp-replay-pool-hash-'))
    poolFile = writeBrasileiraoReplayPool(dir)
    poolHash = sha256(JSON.parse(readFileSync(poolFile, 'utf8')).pools)
    // An object with correct headers but corrupt content at the expected immutable key.
    partlessPoolFile = join(dir, 'partless.json')
    writeFileSync(partlessPoolFile, JSON.stringify({ engineVersion: ENGINE_VERSION, pool: 'multi-brasileirao', pools: { 'english:base': pool } }))
    // The file of the previous engine version, which has no catalog: read by its version and group.
    previousPoolFile = join(dir, 'previous.json')
    writeFileSync(previousPoolFile, JSON.stringify({ engineVersion: PREVIOUS_ENGINE_VERSION, pool: 'multi-brasileirao', pools: { 'brasileirao:base': pool } }))
    const formation = FORMATIONS.find((item) => item.id === '4-3-3')!
    const budget = rerollBudget(false, false)
    let draft = startDraft(pool, formation, mulberry32(deriveMultiplayerDraftSeed(roomSeed, 1)), budget.total, false, potPicksFor('roundRobin'), budget.adGated)
    ops = []
    while (!isDraftDone(draft)) {
      const option = draft.current.players
        .map((candidate, index) => ({ candidate, index, slots: eligibleSlotsFor(candidate, draft) }))
        .find((entry) => entry.slots.length > 0)
      if (!option) throw new Error('test draft has no eligible player')
      ops.push(['p', option.index, option.slots[0]])
      draft = pickPlayer(draft, option.candidate, option.slots[0])
    }
    xi = draft.picks.map((pick, index) => ({ pos: formation.slots[index].pos, name: pick!.name, overall: pick!.overall }))
    // The first seed whose draft has both kinds of move: two signed players changing places, and
    // one stepping into an open slot.
    const fresh = () => startDraft(pool, formation, mulberry32(deriveMultiplayerDraftSeed(roomSeed, 1)), budget.total, false, potPicksFor('roundRobin'), budget.adGated)
    for (let seed = 1; seed <= 40 && movedOps.length === 0; seed++) {
      const moved = playDraftWithSwaps(fresh(), { seed })
      if (moved.exchanges === 0 || moved.intoOpenSlot === 0) continue
      movedOps = moved.ops
      movedXI = moved.draft.picks.map((pick, index) => ({ pos: formation.slots[index].pos, name: pick!.name, overall: pick!.overall }))
    }
    if (movedOps.length === 0) throw new Error('no seed in 1..40 gives a draft with both kinds of move')
  })

  afterAll(() => {
    if (dir) rmSync(dir, { recursive: true, force: true })
  })

  const storage = (file = poolFile) => ({ [`replay-pools/${legacyBrasileiraoPath}`]: file })
  const draftingRoom = (replayPoolHash: string | null) => {
    const startedAt = new Date(Date.now() - 60_000).toISOString()
    const now = new Date().toISOString()
    return {
      id: roomId,
      code: roomCode,
      visibility: 'public',
      status: 'drafting',
      engine_version: ENGINE_VERSION,
      competition: 'brasileirao',
      league: 'brasileirao',
      mode: 'roundRobin',
      capacity,
      seed: roomSeed,
      host_player_id: otherSeatId,
      current_round: 0,
      live_state: null,
      settings: {},
      replay_pool_hash: replayPoolHash,
      created_at: startedAt,
      updated_at: startedAt,
      started_at: startedAt,
      players: [
        { id: seatId, room_id: roomId, auth_user_id: userId, is_cpu: false, is_member: false, guest_token: seatToken, formation_id: '4-3-3', draft_status: 'drafting', slot_number: 1, picks_count: 11, draft_ops: [], last_seen_at: now, joined_at: startedAt },
        { id: otherSeatId, room_id: roomId, auth_user_id: otherUserId, is_cpu: false, is_member: false, formation_id: '4-3-3', draft_status: 'confirmed', slot_number: 2, last_seen_at: now, joined_at: startedAt },
      ],
    }
  }
  const forged = () => xi.map((entry, index) => index === 0 ? { ...entry, overall: 99 } : entry)
  const confirm = (submitted = xi) => ({
    body: { action: 'confirm_draft', code: roomCode, playerId: seatId, playerToken: seatToken, draftOps: ops, xi: submitted, average: 80, clientBuildId: CLIENT_BUILD_ID },
    auth: true,
  })
  const committed = (step: StepResult) => step.rpcCalls.find((call) => call.name === 'commit_multiplayer_draft_confirmation')?.args ?? null
  const downloads = (steps: StepResult[]) => steps.flatMap((step) => step.calls.filter((call) => call.startsWith('GET /storage/v1/object/')))
  const failOpenWarns = (step: StepResult) => step.warns.filter((line) => line.includes('confirm-draft indeterminate fail-open'))

  it('downloads the pool once per instance: the second confirm reads it from the cache', () => {
    const steps = run({ user, tables: { multiplayer_rooms: [draftingRoom(poolHash)] }, storage: storage(), requests: [confirm(), confirm()] })
    expect(steps.map((step) => step.body.ok)).toEqual([true, true])
    expect(downloads(steps)).toEqual([`GET /storage/v1/object/replay-pools/${legacyBrasileiraoPath}`])
  })

  // One cache entry per pool file: the object of the catalog for the v8 room, the file of its own
  // version for a room of the previous one. With one entry for the competition, whichever room came
  // second would be judged on the other's pool and its own file would never be read.
  it('keeps the pools of two engine versions of one competition apart in the cache of an instance', () => {
    const previousRoomId = '77777777-7777-4777-8777-777777777777'
    const previousSeatId = '88888888-8888-4888-8888-888888888888'
    const previousHostId = '99999999-9999-4999-8999-999999999999'
    const previousCode = 'ASDFGH'
    const drafting = draftingRoom(null)
    const previous = {
      ...drafting,
      id: previousRoomId,
      code: previousCode,
      engine_version: PREVIOUS_ENGINE_VERSION,
      host_player_id: previousHostId,
      players: drafting.players.map((player) => ({ ...player, room_id: previousRoomId, id: player.id === seatId ? previousSeatId : previousHostId })),
    }
    const confirmPrevious = () => ({ body: { ...confirm().body, code: previousCode, playerId: previousSeatId }, auth: true })
    const previousPath = `v${PREVIOUS_ENGINE_VERSION}/multi-brasileirao.json`
    const steps = run({
      user,
      filterTables: true,
      tables: { multiplayer_rooms: [draftingRoom(poolHash), previous] },
      storage: { ...storage(), [`replay-pools/${previousPath}`]: previousPoolFile },
      requests: [confirm(), confirmPrevious(), confirm(), confirmPrevious()],
    })
    expect(steps.map((step) => [step.body.ok, step.body.engineVersion])).toEqual([[true, ENGINE_VERSION], [true, PREVIOUS_ENGINE_VERSION], [true, ENGINE_VERSION], [true, PREVIOUS_ENGINE_VERSION]])
    expect(steps.map((step) => downloads([step]))).toEqual([
      [`GET /storage/v1/object/replay-pools/${legacyBrasileiraoPath}`],
      [`GET /storage/v1/object/replay-pools/${previousPath}`],
      [],
      [],
    ])
  })

  it('commits the replayed XI of an honest draft on the pool the room started on', () => {
    const [step] = run({ user, tables: { multiplayer_rooms: [draftingRoom(poolHash)] }, storage: storage(), requests: [confirm()] })
    expect(step.body).toMatchObject({ ok: true })
    expect(committed(step)?.p_xi).toEqual(xi)
    expect(failOpenWarns(step)).toEqual([])
  })

  it('refuses a forged XI on the pool the room started on', () => {
    const [step] = run({ user, tables: { multiplayer_rooms: [draftingRoom(poolHash)] }, storage: storage(), requests: [confirm(forged())] })
    expect(step.body).toMatchObject({ ok: false, error: 'invalid-confirm-xi:xi:0' })
    expect(committed(step)).toBeNull()
  })

  it('does not read A for an unknown historical hash; confirmation remains indeterminate', () => {
    const [step] = run({ user, tables: { multiplayer_rooms: [draftingRoom(otherPoolHash)] }, storage: storage(), requests: [confirm(forged())] })
    expect(step.body).toMatchObject({ ok: true, snapshot: { room: { catalogRevisionUnavailable: true } } })
    expect(committed(step)?.p_xi).toEqual(forged())
    expect(downloads([step])).toEqual([])
  })

  it('continues a pinned B private draft across fingerprints, without admitting A or remapping an unavailable pin', () => {
    const ref = catalogPoolRef('multi-ligue1', POSITION_CATALOG_REVISION)!
    const room = {
      ...draftingRoom(ref.contentHash), visibility: 'private', competition: 'ligue1', league: 'ligue1', capacity: 18,
      settings: { catalogRevision: ref.revision },
    }
    const exactCapability = { catalogRevisionProtocol: 1, catalogRevisionCapability: ref.revision }
    const clientA = { catalogRevisionProtocol: 1, engineFingerprint: ENGINE_FINGERPRINT }
    const otherBuild = { ...exactCapability, engineFingerprint: '3'.repeat(64) }
    const compiledBuild = { ...exactCapability, engineFingerprint: ENGINE_FINGERPRINT }
    const progress = (identity: object) => ({ auth: true, body: {
      action: 'draft_progress', code: roomCode, playerId: seatId, playerToken: seatToken,
      clientBuildId: CLIENT_BUILD_ID, picksCount: 3, draftOps: ops.slice(0, 3), ...identity,
    } })
    const confirmWith = (identity: object) => ({ ...confirm(), body: { ...confirm().body, ...identity } })
    const fixed = new Date(Date.parse(room.started_at) + 60_000).toISOString()
    const runRoom = (row: Row, requests: ReturnType<typeof progress>[] | ReturnType<typeof confirmWith>[]) => run({
      now: fixed, user, tables: { multiplayer_rooms: [row] },
      rpc: { record_multiplayer_draft_progress: { body: { updated: true, status: 'drafting', draft_status: 'drafting', picks_count: 3 } } },
      requests,
    })
    const reports = runRoom(room, [progress(compiledBuild), progress(otherBuild), progress(clientA)])
    expect(reports.map((step) => step.body.ok)).toEqual([true, true, false])
    expect(reports[2].body.error).toBe('app-update-required')
    expect(reports.map((step) => step.rpcCalls.find((call) => call.name === 'record_multiplayer_draft_progress')?.args!.p_draft_ops))
      .toEqual([ops.slice(0, 3), ops.slice(0, 3), undefined])
    const [accepted, outdated] = runRoom(room, [confirmWith(otherBuild), confirmWith(clientA)])
    expect(accepted.body).toMatchObject({ ok: true, snapshot: { room: { catalogRevision: ref.revision } } })
    expect(committed(accepted)).not.toBeNull()
    // Here Storage is missing on purpose (indeterminate verification); the browser fixture uses
    // the real B bytes and checks the resumed offer and the verified result.
    expect(downloads([accepted])).toEqual([`GET /storage/v1/object/replay-pools/${ref.path}`])
    expect(outdated.body).toMatchObject({ ok: false, error: 'app-update-required' })
    expect(committed(outdated)).toBeNull()
    // A client that also reads C (both fields, or the list alone) still reads B: it goes on too.
    for (const readsC of [
      { ...exactCapability, catalogRevisionCapabilities: [POSITION_CATALOG_REVISION, BUNDESLIGA_HISTORY_CATALOG_REVISION] },
      { catalogRevisionProtocol: 1, catalogRevisionCapabilities: [POSITION_CATALOG_REVISION, BUNDESLIGA_HISTORY_CATALOG_REVISION] },
    ]) {
      const [reported] = runRoom(room, [progress(readsC)])
      expect(reported.body).toMatchObject({ ok: true })
      const [confirmedC] = runRoom(room, [confirmWith(readsC)])
      expect(confirmedC.body).toMatchObject({ ok: true, snapshot: { room: { catalogRevision: ref.revision } } })
      expect(committed(confirmedC)).not.toBeNull()
    }
    for (const unavailable of [
      { ...room, settings: { catalogRevision: 'v8-unknown' } },
      { ...room, replay_pool_hash: otherPoolHash },
    ]) {
      const [refused] = runRoom(unavailable, [confirmWith(otherBuild)])
      expect(refused.body).toMatchObject({ ok: false, error: 'catalog-pool-unavailable' })
      expect(committed(refused)).toBeNull()
      expect(downloads([refused])).toEqual([])
    }
  })

  // An explicit pin this function cannot read: a revision it does not know (a later function wrote
  // it, then was rolled back), or a hash that is not its digest of B (a build with another B
  // manifest). The draft steps refuse with a recoverable error before any write or download; the pin,
  // the hash, the ops and the seat stay; the match itself (seat reclaim, a ready, live or finished
  // room) goes on; and the same requests pass on the same row once the reader is back. Storage that
  // lacks the object of a pin it does read is the other case: below, at the start of a lobby.
  describe('a B room whose catalog this function cannot read now', () => {
    const ref = catalogPoolRef('multi-ligue1', POSITION_CATALOG_REVISION)!
    const capable = { catalogRevisionProtocol: 1, catalogRevisionCapability: POSITION_CATALOG_REVISION }
    const bStorage = () => ({ [`replay-pools/${ref.path}`]: bPoolFile })
    let bPoolFile = ''
    let otherReader = ''
    const bOps: MultiplayerDraftTraceOp[] = []
    let bXI: { pos: string; name: string; overall: number }[] = []

    beforeAll(async () => {
      bPoolFile = join(exportPositionCatalog(dir), ref.path)
      // A function built with another B manifest: same revision id, another digest for this group.
      otherReader = fixtureImportMap(dir, 'other-reader', {
        [POSITION_MANIFEST_MODULE]: `export const POSITION_V8_DIGESTS = ${JSON.stringify({ ...POSITION_V8_DIGESTS, 'multi-ligue1': 'e'.repeat(64) })}\n`,
      })
      // An honest draft of the seat on B, as the client deals it.
      await loadPool('ligue1', false, 8, POSITION_CATALOG_REVISION)
      const pool = getPool('ligue1', false, 8, POSITION_CATALOG_REVISION)
      const formation = FORMATIONS.find((item) => item.id === '4-3-3')!
      const budget = rerollBudget(false, false)
      let draft = startDraft(pool, formation, mulberry32(deriveMultiplayerDraftSeed(roomSeed, 1)), budget.total, false, potPicksFor('roundRobin'), budget.adGated)
      while (!isDraftDone(draft)) {
        const option = draft.current.players
          .map((candidate, index) => ({ candidate, index, slots: eligibleSlotsFor(candidate, draft) }))
          .find((entry) => entry.slots.length > 0)
        if (!option) throw new Error('test draft has no eligible player')
        bOps.push(['p', option.index, option.slots[0]])
        draft = pickPlayer(draft, option.candidate, option.slots[0])
      }
      bXI = draft.picks.map((pick, index) => ({ pos: formation.slots[index].pos, name: pick!.name, overall: pick!.overall }))
    }, 120_000)

    const bRoom = (extra: Row = {}) => ({
      ...draftingRoom(ref.contentHash), visibility: 'private', competition: 'ligue1', league: 'ligue1', capacity: 18,
      settings: { catalogRevision: ref.revision }, ...extra,
    })
    const unknownPin = () => bRoom({ settings: { catalogRevision: 'v8-unknown' } })
    const otherHash = () => bRoom({ replay_pool_hash: otherPoolHash })
    const fixed = () => new Date(Date.now() + 60_000).toISOString()
    const progressB = { auth: true, body: {
      action: 'draft_progress', code: roomCode, playerId: seatId, playerToken: seatToken,
      clientBuildId: CLIENT_BUILD_ID, picksCount: 3, draftOps: [] as unknown[], ...capable,
    } }
    const confirmB = { auth: true, body: {
      action: 'confirm_draft', code: roomCode, playerId: seatId, playerToken: seatToken,
      draftOps: [] as unknown[], xi: [] as unknown[], average: 80, clientBuildId: CLIENT_BUILD_ID, ...capable,
    } }
    const draftSteps = () => [
      { ...progressB, body: { ...progressB.body, draftOps: bOps.slice(0, 3) } },
      { ...confirmB, body: { ...confirmB.body, draftOps: bOps, xi: bXI } },
    ]
    const runB = (row: Row, requests: { body: Row; auth?: boolean }[], importMap?: string) => run({
      now: fixed(), user, tables: { multiplayer_rooms: [row] }, storage: bStorage(),
      rpc: { record_multiplayer_draft_progress: { body: { updated: true, status: 'drafting', draft_status: 'drafting', picks_count: 3 } } },
      requests,
    }, { importMap })
    const recorded = (step: StepResult) => step.rpcCalls.find((call) => call.name === 'record_multiplayer_draft_progress')?.args ?? null
    const roomWrites = (step: StepResult) => step.writes.filter((write) => write.table === 'multiplayer_rooms')
    const unavailableWarns = (step: StepResult) => step.warns
      .filter((line) => line.includes('[multiplayer-room] catalog-pool-unavailable'))
      .map((line) => JSON.parse(line.slice(line.indexOf('{'))))

    it('refuses its draft steps before any write or download, and passes the same steps on the same row once the reader is back', () => {
      const cases: [string, Row, string | undefined, string][] = [
        ['unknown revision', unknownPin(), undefined, 'unknown-revision'],
        ['hash that is not its digest', otherHash(), undefined, 'hash-not-in-manifest'],
        ['function with another B manifest', bRoom(), otherReader, 'hash-not-in-manifest'],
      ]
      for (const [name, row, importMap, reason] of cases) {
        const steps = runB(row, draftSteps(), importMap)
        for (const step of steps) {
          expect(step.body, name).toMatchObject({ ok: false, error: 'catalog-pool-unavailable' })
          expect(recorded(step), name).toBeNull()
          expect(committed(step), name).toBeNull()
          expect(downloads([step]), name).toEqual([])
          expect(roomWrites(step), name).toEqual([])
          expect(unavailableWarns(step), name).toEqual([expect.objectContaining({ code: roomCode, status: 'drafting', reason })])
        }
      }
      // The reader of the room is back (the function of this tree, same row, same pin and hash):
      // the same report is written as sent, and the same confirmation is verified on B.
      const [progress, confirmed] = runB(bRoom(), draftSteps())
      expect(progress.body).toMatchObject({ ok: true })
      expect(recorded(progress)?.p_draft_ops).toEqual(bOps.slice(0, 3))
      expect(confirmed.body, JSON.stringify(confirmed.body)).toMatchObject({ ok: true, snapshot: { room: { catalogRevision: ref.revision } } })
      expect(committed(confirmed)?.p_xi).toEqual(bXI)
      expect(failOpenWarns(confirmed)).toEqual([])
      expect(downloads([confirmed])).toEqual([`GET /storage/v1/object/replay-pools/${ref.path}`])
      expect(roomWrites(confirmed).filter((write) => write.body && ('replay_pool_hash' in write.body || 'settings' in write.body))).toEqual([])
    })

    it('lets the seat back into a started room of an unreadable pin, keeps the pin, and refuses only a lobby seat', () => {
      const join = { auth: true, body: { action: 'join_room', code: roomCode, playerId: seatId, playerToken: seatToken, clientBuildId: CLIENT_BUILD_ID, ...capable } }
      for (const status of ['drafting', 'ready', 'live', 'finished']) {
        for (const [name, row] of [['unknown revision', unknownPin()], ['other hash', otherHash()]] as [string, Row][]) {
          const seated: Row = { ...row, status }
          const seat = (seated.players as Row[]).find((player) => player.id === seatId)!
          const [step] = run({
            now: fixed(), user, tables: { multiplayer_rooms: [seated] },
            updates: { multiplayer_players: { ...seat, guest_token: undefined } },
            rpc: reconciled(seated),
            requests: [join],
          })
          expect(step.body, `${status} ${name}: ${JSON.stringify(step.body)}`).toMatchObject({ ok: true, snapshot: { room: { status, catalogRevisionUnavailable: true } } })
          expect(downloads([step])).toEqual([])
          // A room write (a ready room goes on to its next round here) keeps the pin and the hash.
          for (const write of roomWrites(step)) {
            expect(write.body && 'replay_pool_hash' in write.body, `${status} ${name}`).toBe(false)
            if (write.body?.settings) expect((write.body.settings as Row).catalogRevision, `${status} ${name}`).toBe((seated.settings as Row).catalogRevision)
          }
        }
      }
      // A lobby admitted on a revision this function does not know leads to a draft it cannot run:
      // the seat is refused before it is claimed, and the lobby keeps its admission.
      const lobbyRow = { ...bRoom(), status: 'lobby', started_at: null, replay_pool_hash: null, settings: { catalogAdmission: 'v8-unknown' } }
      const [lobbyJoin] = run({ user, tables: { multiplayer_rooms: [lobbyRow] }, requests: [{ ...join, body: { ...join.body, playerId: undefined, playerToken: undefined } }] })
      expect(lobbyJoin.body).toMatchObject({ ok: false, error: 'catalog-pool-unavailable' })
      expect(lobbyJoin.rpcCalls.map((call) => call.name)).not.toContain('claim_multiplayer_room_seat')
      expect(roomWrites(lobbyJoin)).toEqual([])
    })

    it('starts an admitted B lobby only on the B object: refuses while it is missing, then pins the same revision and hash', () => {
      const started = lobby()
      const lobbyB = { ...started.room, competition: 'ligue1', league: 'ligue1', capacity: 18, settings: { catalogAdmission: ref.revision } }
      const startB = { ...start, body: { ...start.body, ...capable } }
      const startWith = (storageMap: Record<string, string>, importMap?: string) => run({
        user, tables: { multiplayer_rooms: [lobbyB], multiplayer_players: started.players }, rpc: reconciled(lobbyB),
        storage: storageMap, requests: [startB],
      }, { importMap })[0]
      // Storage lacks the object (the alias of A and the object of A are there): no claim, no A.
      const legacyObjects = { [`replay-pools/${catalogPoolRef('multi-ligue1', LEGACY_CATALOG_REVISION)!.path}`]: poolFile, [`replay-pools/${multiplayerReplayPoolPath('multi-ligue1', ENGINE_VERSION)}`]: poolFile }
      for (const [name, step] of [['object missing', startWith(legacyObjects)], ['another B manifest', startWith({ ...legacyObjects, ...bStorage() }, otherReader)]] as const) {
        expect(step.body, name).toMatchObject({ ok: false, error: 'draft-verifier-unavailable' })
        expect(claimOf(step), name).toBeNull()
        expect(roomWrites(step), name).toEqual([])
        expect(downloads([step]).every((call) => call.includes('/v8/revisions/v8-league-positions/')), name).toBe(true)
      }
      // The object is back: the claim pins B and its digest, and drops the admission.
      const step = startWith(bStorage())
      const claim = claimOf(step)
      expect(claim).toMatchObject({ status: 'drafting', replay_pool_hash: ref.contentHash, settings: { catalogRevision: ref.revision } })
      expect((claim?.settings as Row).catalogAdmission).toBe(ref.revision)
      expect(downloads([step])).toEqual([`GET /storage/v1/object/replay-pools/${ref.path}`])
    })
  })

  // A room of revision C (the Bundesliga with its history): only a client that lists C among the
  // revisions it reads takes a seat in it or drafts in it, and its draft is replayed on C's own
  // object. B's Bundesliga deals other squads, so the same positional ops are another draft there.
  describe('a room of revision C (v8-bundesliga-history)', () => {
    const cRef = catalogPoolRef('multi-bundesliga', BUNDESLIGA_HISTORY_CATALOG_REVISION)!
    const bRef = catalogPoolRef('multi-bundesliga', POSITION_CATALOG_REVISION)!
    const readsC = { catalogRevisionProtocol: 1, catalogRevisionCapability: POSITION_CATALOG_REVISION, catalogRevisionCapabilities: [POSITION_CATALOG_REVISION, BUNDESLIGA_HISTORY_CATALOG_REVISION] }
    const readsBOnly = { catalogRevisionProtocol: 1, catalogRevisionCapability: POSITION_CATALOG_REVISION }
    const clientA = { catalogRevisionProtocol: 1, engineFingerprint: ENGINE_FINGERPRINT }
    let cPoolFile = ''
    let bPoolFile = ''
    let cOps: MultiplayerDraftTraceOp[] = []
    let cXI: { pos: string; name: string; overall: number }[] = []
    // The XI the ops of the C draft give on B's Bundesliga (null: an op is not legal there).
    let cOpsOnB: { pos: string; name: string; overall: number }[] | null = null

    beforeAll(() => {
      cPoolFile = join(exportCatalogRevision(dir, BUNDESLIGA_HISTORY_CATALOG_REVISION), cRef.path)
      bPoolFile = join(exportPositionCatalog(dir), bRef.path)
      // The honest draft of seat 1 on the exported C object, as a C client deals it.
      const drafted = greedyDraft(exportedSquads(cPoolFile, 'bundesliga:base'), roomSeed, 1, BUNDESLIGA_HISTORY_CATALOG_REVISION)
      cOps = drafted.ops
      cXI = drafted.xi
      cOpsOnB = replayPickOps(exportedSquads(bPoolFile, 'bundesliga:base'), roomSeed, 1, cOps, POSITION_CATALOG_REVISION)
    }, 120_000)

    const cStorage = () => ({ [`replay-pools/${cRef.path}`]: cPoolFile })
    const bStorage = () => ({ [`replay-pools/${bRef.path}`]: bPoolFile })
    const cRoom = (extra: Row = {}) => ({
      ...draftingRoom(cRef.contentHash), visibility: 'private', competition: 'bundesliga', league: 'bundesliga', capacity: 18,
      settings: { catalogRevision: BUNDESLIGA_HISTORY_CATALOG_REVISION }, ...extra,
    })
    const fixed = () => new Date(Date.now() + 60_000).toISOString()
    const progressC = (identity: object, draftOps = cOps.slice(0, 3)) => ({ auth: true, body: {
      action: 'draft_progress', code: roomCode, playerId: seatId, playerToken: seatToken,
      clientBuildId: CLIENT_BUILD_ID, picksCount: 3, draftOps, ...identity,
    } })
    const confirmC = (identity: object, submitted = cXI, draftOps = cOps) => ({ auth: true, body: {
      action: 'confirm_draft', code: roomCode, playerId: seatId, playerToken: seatToken,
      draftOps, xi: submitted, average: 80, clientBuildId: CLIENT_BUILD_ID, ...identity,
    } })
    const runC = (row: Row, requests: { body: Row; auth?: boolean }[], storageMap: Record<string, string> = cStorage()) => run({
      now: fixed(), user, tables: { multiplayer_rooms: [row] }, storage: storageMap,
      rpc: { record_multiplayer_draft_progress: { body: { updated: true, status: 'drafting', draft_status: 'drafting', picks_count: 3 } } },
      requests,
    })
    const recorded = (step: StepResult) => step.rpcCalls.find((call) => call.name === 'record_multiplayer_draft_progress')?.args ?? null
    const roomWrites = (step: StepResult) => step.writes.filter((write) => write.table === 'multiplayer_rooms')
    const cDownload = `GET /storage/v1/object/replay-pools/${cRef.path}`

    it('drafts and confirms for a C reader: the confirm commits the XI replayed on the C object', () => {
      expect(cRef.path).toMatch(/^v8\/revisions\/v8-bundesliga-history\/multi-bundesliga-[0-9a-f]{64}\.json$/)
      const [progress, confirmed] = runC(cRoom(), [progressC(readsC), confirmC(readsC)])
      expect(progress.body).toMatchObject({ ok: true })
      expect(recorded(progress)?.p_draft_ops).toEqual(cOps.slice(0, 3))
      expect(confirmed.body, JSON.stringify(confirmed.body)).toMatchObject({ ok: true, snapshot: { room: { catalogRevision: BUNDESLIGA_HISTORY_CATALOG_REVISION } } })
      expect(committed(confirmed)?.p_xi).toEqual(cXI)
      expect(failOpenWarns(confirmed)).toEqual([])
      expect(downloads([confirmed])).toEqual([cDownload])
      expect(roomWrites(confirmed).filter((write) => write.body && ('replay_pool_hash' in write.body || 'settings' in write.body))).toEqual([])
    })

    it('answers app-update-required to a reader of B only and to a client A, before any write or download', () => {
      for (const [name, identity] of [['reader of B only', readsBOnly], ['client A', clientA], ['no protocol', {}]] as const) {
        for (const step of runC(cRoom(), [progressC(identity), confirmC(identity)])) {
          expect(step.body, name).toMatchObject({ ok: false, error: 'app-update-required' })
          expect(recorded(step), name).toBeNull()
          expect(committed(step), name).toBeNull()
          expect(downloads([step]), name).toEqual([])
          expect(roomWrites(step), name).toEqual([])
        }
      }
    })

    it('refuses a forged XI on the C object', () => {
      const forgedC = cXI.map((entry, index) => index === 0 ? { ...entry, overall: 99 } : entry)
      const [step] = runC(cRoom(), [confirmC(readsC, forgedC)])
      expect(step.body).toMatchObject({ ok: false, error: 'invalid-confirm-xi:xi:0' })
      expect(committed(step)).toBeNull()
      expect(downloads([step])).toEqual([cDownload])
    })

    it('refuses the draft steps of a C pin it cannot read, with no write and no download', () => {
      for (const [name, row] of [
        ['hash that is not the digest of C', cRoom({ replay_pool_hash: otherPoolHash })],
        ['digest of B under a pin of C', cRoom({ replay_pool_hash: bRef.contentHash })],
        ['unknown revision', cRoom({ settings: { catalogRevision: 'v8-unknown' } })],
      ] as const) {
        for (const step of runC(row, [progressC(readsC), confirmC(readsC)], { ...cStorage(), ...bStorage() })) {
          expect(step.body, name).toMatchObject({ ok: false, error: 'catalog-pool-unavailable' })
          expect(recorded(step), name).toBeNull()
          expect(committed(step), name).toBeNull()
          expect(downloads([step]), name).toEqual([])
          expect(roomWrites(step), name).toEqual([])
        }
      }
    })

    it('gives another XI for the same ops on B\'s Bundesliga: a C draft judged on B is refused', () => {
      // The ops are positions in the offers: on another pool they pick other players (or none).
      expect(cOpsOnB).not.toEqual(cXI)
      const bRoom = cRoom({ replay_pool_hash: bRef.contentHash, settings: { catalogRevision: POSITION_CATALOG_REVISION } })
      const [step] = runC(bRoom, [confirmC(readsC)], bStorage())
      expect(String(step.body.error)).toMatch(/^invalid-confirm-xi:/)
      expect(committed(step)).toBeNull()
      expect(downloads([step])).toEqual([`GET /storage/v1/object/replay-pools/${bRef.path}`])
    })

    it('seats only a C reader in an admitted C lobby, refusing the others before the seat claim', () => {
      const now = new Date().toISOString()
      const host = { id: otherSeatId, room_id: roomId, auth_user_id: otherUserId, is_cpu: false, draft_status: 'pending', slot_number: 1, last_seen_at: now, joined_at: now }
      const mine = { id: seatId, room_id: roomId, auth_user_id: userId, is_cpu: false, draft_status: 'pending', slot_number: 2, last_seen_at: now, joined_at: now }
      const lobbyC = {
        ...cRoom(), status: 'lobby', host_player_id: otherSeatId, creator_auth_user_id: otherUserId, started_at: null, replay_pool_hash: null,
        created_at: now, updated_at: now, settings: { catalogAdmission: BUNDESLIGA_HISTORY_CATALOG_REVISION }, players: [host],
      }
      const joinAs = (identity: object) => run({
        user,
        tables: { multiplayer_rooms: [lobbyC] },
        rpc: {
          claim_multiplayer_room_seat: { body: mine },
          reconcile_multiplayer_room_presence: { body: { ...lobbyC, players: undefined } },
          mp_room_live_rooms: { body: [{ hosts_directory_room: false, directory_joined: 0, legacy_joined: 0 }] },
        },
        storage: cStorage(),
        requests: [{ auth: true, body: { action: 'join_room', code: roomCode, clientBuildId: CLIENT_BUILD_ID, clientPlatform: 'web', ...identity } }],
      })[0]
      const claims = (step: StepResult) => step.rpcCalls.filter((call) => call.name === 'claim_multiplayer_room_seat')
      for (const [name, identity] of [['reader of B only', readsBOnly], ['client A', clientA]] as const) {
        const step = joinAs(identity)
        expect(step.body, name).toMatchObject({ ok: false, error: 'app-update-required' })
        expect(claims(step), name).toEqual([])
        expect(step.writes, name).toEqual([])
      }
      const seated = joinAs(readsC)
      expect(seated.body, JSON.stringify(seated.body)).toMatchObject({ ok: true, session: { roomCode, playerId: seatId } })
      expect(claims(seated)).toHaveLength(1)
      expect(claims(seated)[0].args).toMatchObject({ p_room_id: roomId, p_auth_user_id: userId })
    })

    it('starts an admitted C lobby on the C object: the claim pins C and its digest, and the CPU seats are filled', () => {
      const started = lobby()
      const lobbyC = { ...started.room, competition: 'bundesliga', league: 'bundesliga', capacity: 18, settings: { catalogAdmission: BUNDESLIGA_HISTORY_CATALOG_REVISION } }
      const startC = (identity: object, storageMap: Record<string, string>) => run({
        user, tables: { multiplayer_rooms: [lobbyC], multiplayer_players: started.players },
        rpc: { ...reconciled(lobbyC), complete_multiplayer_draft_initialization: { body: { id: roomId } } },
        // The row the lobby->drafting claim answers with, so the start goes on to the CPU seats.
        updates: { multiplayer_rooms: { ...lobbyC, players: undefined, status: 'drafting', settings: { catalogRevision: BUNDESLIGA_HISTORY_CATALOG_REVISION }, replay_pool_hash: cRef.contentHash } },
        storage: storageMap, requests: [{ ...start, body: { ...start.body, ...identity } }],
      })[0]
      // A host that does not read C, and Storage without the object of C (B's is there): no claim.
      for (const [name, step, error] of [
        ['reader of B only', startC(readsBOnly, cStorage()), 'app-update-required'],
        ['object of C missing', startC(readsC, bStorage()), 'draft-verifier-unavailable'],
      ] as const) {
        expect(step.body, name).toMatchObject({ ok: false, error })
        expect(claimOf(step), name).toBeNull()
        expect(roomWrites(step), name).toEqual([])
        expect(downloads([step]).every((call) => call === cDownload), name).toBe(true)
      }
      const step = startC(readsC, { ...cStorage(), ...bStorage() })
      const claim = claimOf(step)
      expect(claim).toMatchObject({ status: 'drafting', replay_pool_hash: cRef.contentHash, settings: { catalogRevision: BUNDESLIGA_HISTORY_CATALOG_REVISION } })
      expect((claim?.settings as Row).catalogAdmission).toBe(BUNDESLIGA_HISTORY_CATALOG_REVISION)
      expect(downloads([step])).toEqual([cDownload])
      expect(step.rpcCalls.map((call) => call.name)).not.toContain('rollback_multiplayer_draft_initialization')
      // The 16 CPU seats of the 18, each with an XI dealt from the C object.
      const cpuRows = step.writes
        .filter((write) => write.method === 'POST' && write.table === 'multiplayer_players')
        .flatMap((write) => (Array.isArray(write.body) ? write.body : [write.body]) as Row[])
        .filter((row) => row?.is_cpu === true)
      expect(cpuRows.map((row) => row.slot_number)).toEqual(Array.from({ length: 16 }, (_, index) => index + 3))
      for (const row of cpuRows) expect((row.xi as unknown[]).length, `slot ${row.slot_number}`).toBe(11)
      expect(step.body, JSON.stringify(step.body)).toMatchObject({ ok: true })
    })

    // New-room allocation does not change the catalog of an existing lobby or started room.
    describe('Bundesliga rooms that already exist', () => {
      const aRef = catalogPoolRef('multi-bundesliga', LEGACY_CATALOG_REVISION)!
      const aDownload = `GET /storage/v1/object/replay-pools/${aRef.path}`
      const bDownload = `GET /storage/v1/object/replay-pools/${bRef.path}`
      let aPoolFile = ''
      let aDraft: ReturnType<typeof greedyDraft>
      let bDraft: ReturnType<typeof greedyDraft>

      beforeAll(() => {
        // The A export of this tree (the alias v8/multi-bundesliga.json), served at A's immutable key.
        const out = join(dir, 'legacy-bundesliga')
        execFileSync(process.execPath, ['scripts/build-engine-bundle.mjs', '--skip-engine', '--export-replay-pools', '--engine-version=8', `--out-dir=${out}`], { stdio: 'pipe' })
        aPoolFile = join(out, 'v8/multi-bundesliga.json')
        aDraft = greedyDraft(exportedSquads(aPoolFile, 'bundesliga:base'), roomSeed, 1, LEGACY_CATALOG_REVISION)
        bDraft = greedyDraft(exportedSquads(bPoolFile, 'bundesliga:base'), roomSeed, 1, POSITION_CATALOG_REVISION)
      }, 120_000)

      const everyCatalog = () => ({ [`replay-pools/${aRef.path}`]: aPoolFile, ...bStorage(), ...cStorage() })

      it('has three different Bundesliga pools: A, B and C each have their own digest', () => {
        expect(new Set([aRef.contentHash, bRef.contentHash, cRef.contentHash]).size).toBe(3)
        expect(sha256(JSON.parse(readFileSync(aPoolFile, 'utf8')).pools)).toBe(aRef.contentHash)
      })

      it('starts a lobby without an admission on A for a host that reads C: the claim pins A and its digest', () => {
        const started = lobby()
        const lobbyA = { ...started.room, competition: 'bundesliga', league: 'bundesliga', capacity: 18, settings: {} }
        const [step] = run({
          user, tables: { multiplayer_rooms: [lobbyA], multiplayer_players: started.players }, rpc: reconciled(lobbyA),
          storage: everyCatalog(), requests: [{ ...start, body: { ...start.body, ...readsC } }],
        })
        const claim = claimOf(step)
        expect(claim, JSON.stringify(step.body)).toMatchObject({ status: 'drafting', replay_pool_hash: aRef.contentHash, settings: { catalogRevision: LEGACY_CATALOG_REVISION } })
        expect((claim?.settings as Row).catalogAdmission).toBeUndefined()
        expect(downloads([step])).toEqual([aDownload])
      })

      // Also with the Sudamericana row on D beside it, and for the client that reads D: a room pinned
      // to A, to B or to C is judged on the object of its own pin.
      it('replays a room pinned to A, to B or to C on the object of its pin, and commits that XI verified', () => {
        const readsBCD = { ...readsC, catalogRevisionCapabilities: [...readsC.catalogRevisionCapabilities, SUDAMERICANA_EXPANSION_CATALOG_REVISION] }
        for (const [name, ref, revision, drafted, download] of [
          ['pin A', aRef, LEGACY_CATALOG_REVISION, aDraft, aDownload],
          ['pin B', bRef, POSITION_CATALOG_REVISION, bDraft, bDownload],
          ['pin C', cRef, BUNDESLIGA_HISTORY_CATALOG_REVISION, { ops: cOps, xi: cXI }, cDownload],
        ] as const) {
          for (const [who, identity] of [['reader of B and C', readsC], ['reader of B, C and D', readsBCD]] as const) {
            const pinned = cRoom({ replay_pool_hash: ref.contentHash, settings: { catalogRevision: revision } })
            const [progress, confirmed] = run({
              now: fixed(), user, tables: { multiplayer_rooms: [pinned] }, storage: everyCatalog(),
              rpc: { record_multiplayer_draft_progress: { body: { updated: true, status: 'drafting', draft_status: 'drafting', picks_count: 3 } } },
              requests: [progressC(identity, drafted.ops.slice(0, 3)), confirmC(identity, drafted.xi, drafted.ops)],
            })
            expect(progress.body, `${name}, ${who}`).toMatchObject({ ok: true })
            expect(recorded(progress)?.p_draft_ops, `${name}, ${who}`).toEqual(drafted.ops.slice(0, 3))
            expect(confirmed.body, `${name}, ${who}: ${JSON.stringify(confirmed.body)}`).toMatchObject({ ok: true, snapshot: { room: { catalogRevision: revision } } })
            expect(committed(confirmed)?.p_xi, `${name}, ${who}`).toEqual(drafted.xi)
            expect(failOpenWarns(confirmed), `${name}, ${who}`).toEqual([])
            expect(downloads([progress, confirmed]), `${name}, ${who}`).toEqual([download])
            // No write moves the pin or the hash of the room.
            expect(roomWrites(confirmed).filter((write) => write.body && ('replay_pool_hash' in write.body || 'settings' in write.body)), `${name}, ${who}`).toEqual([])
          }
        }
      })
    })
  })

  // A room of revision D (the expanded Sudamericana): only a client that lists D among the revisions
  // it reads takes a seat in it or drafts in it; the published build of C (B and C) is refused like a
  // client A. Its draft is replayed on D's own object. A's Sudamericana deals other squads, so the same
  // positional ops are another draft there, and an A room keeps playing on A's object.
  describe('a room of revision D (v8-sudamericana-expansion)', () => {
    const D = SUDAMERICANA_EXPANSION_CATALOG_REVISION
    const dRef = catalogPoolRef('multi-sudamericana', D)!
    const aRef = catalogPoolRef('multi-sudamericana', LEGACY_CATALOG_REVISION)!
    const readsD = { catalogRevisionProtocol: 1, catalogRevisionCapability: POSITION_CATALOG_REVISION, catalogRevisionCapabilities: [POSITION_CATALOG_REVISION, BUNDESLIGA_HISTORY_CATALOG_REVISION, D] }
    // The build published before D (#359): it lists B and C.
    const readsBC = { catalogRevisionProtocol: 1, catalogRevisionCapability: POSITION_CATALOG_REVISION, catalogRevisionCapabilities: [POSITION_CATALOG_REVISION, BUNDESLIGA_HISTORY_CATALOG_REVISION] }
    const readsBOnly = { catalogRevisionProtocol: 1, catalogRevisionCapability: POSITION_CATALOG_REVISION }
    const clientA = { catalogRevisionProtocol: 1, engineFingerprint: ENGINE_FINGERPRINT }
    let dPoolFile = ''
    let aPoolFile = ''
    let dOps: MultiplayerDraftTraceOp[] = []
    let dXI: { pos: string; name: string; overall: number }[] = []
    let aOps: MultiplayerDraftTraceOp[] = []
    let aXI: { pos: string; name: string; overall: number }[] = []
    // The XI the ops of the D draft give on A's Sudamericana (null: an op is not legal there).
    let dOpsOnA: { pos: string; name: string; overall: number }[] | null = null

    beforeAll(() => {
      dPoolFile = join(exportCatalogRevision(dir, D), dRef.path)
      // A's object: the v8 export of this tree (its digest is LEGACY_V8_DIGESTS', checked elsewhere).
      const legacy = join(dir, 'legacy-sudamericana')
      execFileSync(process.execPath, ['scripts/build-engine-bundle.mjs', '--skip-engine', '--export-replay-pools', '--engine-version=8', `--out-dir=${legacy}`], { stdio: 'pipe' })
      aPoolFile = join(legacy, 'v8/multi-sudamericana.json')
      const drafted = greedyDraft(exportedSquads(dPoolFile, 'sudamericana:base'), roomSeed, 1, D)
      dOps = drafted.ops
      dXI = drafted.xi
      dOpsOnA = replayPickOps(exportedSquads(aPoolFile, 'sudamericana:base'), roomSeed, 1, dOps, LEGACY_CATALOG_REVISION)
      const onA = greedyDraft(exportedSquads(aPoolFile, 'sudamericana:base'), roomSeed, 1, LEGACY_CATALOG_REVISION)
      aOps = onA.ops
      aXI = onA.xi
    }, 240_000)

    const dStorage = () => ({ [`replay-pools/${dRef.path}`]: dPoolFile })
    const aStorage = () => ({ [`replay-pools/${aRef.path}`]: aPoolFile })
    const dRoom = (extra: Row = {}) => ({
      ...draftingRoom(dRef.contentHash), visibility: 'private', competition: 'sudamericana', league: 'sudamericana', mode: 'sudamericana', capacity: 32,
      settings: { catalogRevision: D }, ...extra,
    })
    const fixed = () => new Date(Date.now() + 60_000).toISOString()
    const progressD = (identity: object, draftOps = dOps.slice(0, 3)) => ({ auth: true, body: {
      action: 'draft_progress', code: roomCode, playerId: seatId, playerToken: seatToken,
      clientBuildId: CLIENT_BUILD_ID, picksCount: 3, draftOps, ...identity,
    } })
    const confirmD = (identity: object, submitted = dXI, draftOps = dOps) => ({ auth: true, body: {
      action: 'confirm_draft', code: roomCode, playerId: seatId, playerToken: seatToken,
      draftOps, xi: submitted, average: 80, clientBuildId: CLIENT_BUILD_ID, ...identity,
    } })
    const runD = (row: Row, requests: { body: Row; auth?: boolean }[], storageMap: Record<string, string> = dStorage()) => run({
      now: fixed(), user, tables: { multiplayer_rooms: [row] }, storage: storageMap,
      rpc: { record_multiplayer_draft_progress: { body: { updated: true, status: 'drafting', draft_status: 'drafting', picks_count: 3 } } },
      requests,
    })
    const recorded = (step: StepResult) => step.rpcCalls.find((call) => call.name === 'record_multiplayer_draft_progress')?.args ?? null
    const roomWrites = (step: StepResult) => step.writes.filter((write) => write.table === 'multiplayer_rooms')
    const dDownload = `GET /storage/v1/object/replay-pools/${dRef.path}`
    const aDownload = `GET /storage/v1/object/replay-pools/${aRef.path}`

    it('drafts and confirms for a D reader: the confirm commits the XI replayed on the D object', () => {
      expect(dRef.path).toMatch(/^v8\/revisions\/v8-sudamericana-expansion\/multi-sudamericana-[0-9a-f]{64}\.json$/)
      expect(exportedSquads(dPoolFile, 'sudamericana:base')).toHaveLength(117)
      const [progress, confirmed] = runD(dRoom(), [progressD(readsD), confirmD(readsD)])
      expect(progress.body).toMatchObject({ ok: true })
      expect(recorded(progress)?.p_draft_ops).toEqual(dOps.slice(0, 3))
      expect(confirmed.body, JSON.stringify(confirmed.body)).toMatchObject({ ok: true, snapshot: { room: { catalogRevision: D } } })
      expect(committed(confirmed)?.p_xi).toEqual(dXI)
      expect(failOpenWarns(confirmed)).toEqual([])
      expect(downloads([confirmed])).toEqual([dDownload])
      expect(roomWrites(confirmed).filter((write) => write.body && ('replay_pool_hash' in write.body || 'settings' in write.body))).toEqual([])
    })

    it('answers app-update-required to the published build (B and C), a reader of B only and a client A, before any write or download', () => {
      for (const [name, identity] of [['published build (B, C)', readsBC], ['reader of B only', readsBOnly], ['client A', clientA], ['no protocol', {}]] as const) {
        for (const step of runD(dRoom(), [progressD(identity), confirmD(identity)])) {
          expect(step.body, name).toMatchObject({ ok: false, error: 'app-update-required' })
          expect(recorded(step), name).toBeNull()
          expect(committed(step), name).toBeNull()
          expect(downloads([step]), name).toEqual([])
          expect(roomWrites(step), name).toEqual([])
        }
      }
    })

    it('refuses a forged XI on the D object', () => {
      const forgedD = dXI.map((entry, index) => index === 0 ? { ...entry, overall: 99 } : entry)
      const [step] = runD(dRoom(), [confirmD(readsD, forgedD)])
      expect(step.body).toMatchObject({ ok: false, error: 'invalid-confirm-xi:xi:0' })
      expect(committed(step)).toBeNull()
      expect(downloads([step])).toEqual([dDownload])
    })

    it('refuses the draft steps of a D pin it cannot read, with no write and no download', () => {
      for (const [name, row] of [
        ['hash that is not the digest of D', dRoom({ replay_pool_hash: otherPoolHash })],
        ['digest of A under a pin of D', dRoom({ replay_pool_hash: aRef.contentHash })],
        ['unknown revision', dRoom({ settings: { catalogRevision: 'v8-unknown' } })],
      ] as const) {
        for (const step of runD(row, [progressD(readsD), confirmD(readsD)], { ...dStorage(), ...aStorage() })) {
          expect(step.body, name).toMatchObject({ ok: false, error: 'catalog-pool-unavailable' })
          expect(recorded(step), name).toBeNull()
          expect(committed(step), name).toBeNull()
          expect(downloads([step]), name).toEqual([])
          expect(roomWrites(step), name).toEqual([])
        }
      }
    })

    it('gives another XI for the same ops on A\'s Sudamericana: a D draft judged on A is refused', () => {
      expect(dOpsOnA).not.toEqual(dXI)
      const aRoom = dRoom({ replay_pool_hash: aRef.contentHash, settings: { catalogRevision: LEGACY_CATALOG_REVISION } })
      const [step] = runD(aRoom, [confirmD(readsD)], aStorage())
      expect(String(step.body.error)).toMatch(/^invalid-confirm-xi:/)
      expect(committed(step)).toBeNull()
      expect(downloads([step])).toEqual([aDownload])
    })

    it('keeps an A Sudamericana room on A for every client: pinned or from before pins, verified on A\'s object', () => {
      for (const [name, row] of [
        ['pinned to A', dRoom({ replay_pool_hash: aRef.contentHash, settings: { catalogRevision: LEGACY_CATALOG_REVISION } })],
        ['no pin, A\'s hash', dRoom({ replay_pool_hash: aRef.contentHash, settings: {} })],
      ] as const) {
        for (const [who, identity] of [['client A', clientA], ['published build (B, C)', readsBC], ['reader of D', readsD]] as const) {
          const [step] = runD(row, [confirmD(identity, aXI, aOps)], aStorage())
          expect(step.body, `${name}, ${who}: ${JSON.stringify(step.body)}`).toMatchObject({ ok: true, snapshot: { room: { catalogRevision: LEGACY_CATALOG_REVISION } } })
          expect(committed(step)?.p_xi, `${name}, ${who}`).toEqual(aXI)
          expect(failOpenWarns(step), `${name}, ${who}`).toEqual([])
          expect(downloads([step]), `${name}, ${who}`).toEqual([aDownload])
        }
      }
    })

    it('seats only a D reader in an admitted D lobby, refusing the others before the seat claim', () => {
      const now = new Date().toISOString()
      const host = { id: otherSeatId, room_id: roomId, auth_user_id: otherUserId, is_cpu: false, draft_status: 'pending', slot_number: 1, last_seen_at: now, joined_at: now }
      const mine = { id: seatId, room_id: roomId, auth_user_id: userId, is_cpu: false, draft_status: 'pending', slot_number: 2, last_seen_at: now, joined_at: now }
      const lobbyD = {
        ...dRoom(), status: 'lobby', host_player_id: otherSeatId, creator_auth_user_id: otherUserId, started_at: null, replay_pool_hash: null,
        created_at: now, updated_at: now, settings: { catalogAdmission: D }, players: [host],
      }
      const joinAs = (identity: object) => run({
        user,
        tables: { multiplayer_rooms: [lobbyD] },
        rpc: {
          claim_multiplayer_room_seat: { body: mine },
          reconcile_multiplayer_room_presence: { body: { ...lobbyD, players: undefined } },
          mp_room_live_rooms: { body: [{ hosts_directory_room: false, directory_joined: 0, legacy_joined: 0 }] },
        },
        storage: dStorage(),
        requests: [{ auth: true, body: { action: 'join_room', code: roomCode, clientBuildId: CLIENT_BUILD_ID, clientPlatform: 'web', ...identity } }],
      })[0]
      const claims = (step: StepResult) => step.rpcCalls.filter((call) => call.name === 'claim_multiplayer_room_seat')
      for (const [name, identity] of [['published build (B, C)', readsBC], ['reader of B only', readsBOnly], ['client A', clientA]] as const) {
        const step = joinAs(identity)
        expect(step.body, name).toMatchObject({ ok: false, error: 'app-update-required' })
        expect(claims(step), name).toEqual([])
        expect(step.writes, name).toEqual([])
      }
      const seated = joinAs(readsD)
      expect(seated.body, JSON.stringify(seated.body)).toMatchObject({ ok: true, session: { roomCode, playerId: seatId } })
      expect(claims(seated)).toHaveLength(1)
    })

    it('starts an admitted D lobby on the D object: the claim pins D and its digest, and the CPU seats are filled', () => {
      const started = lobby()
      const lobbyD = { ...started.room, competition: 'sudamericana', league: 'sudamericana', mode: 'sudamericana', capacity: 32, settings: { catalogAdmission: D } }
      const startD = (identity: object, storageMap: Record<string, string>) => run({
        user, tables: { multiplayer_rooms: [lobbyD], multiplayer_players: started.players },
        rpc: { ...reconciled(lobbyD), complete_multiplayer_draft_initialization: { body: { id: roomId } } },
        updates: { multiplayer_rooms: { ...lobbyD, players: undefined, status: 'drafting', settings: { catalogRevision: D }, replay_pool_hash: dRef.contentHash } },
        storage: storageMap, requests: [{ ...start, body: { ...start.body, ...identity } }],
      })[0]
      for (const [name, step, error] of [
        ['published build (B, C)', startD(readsBC, dStorage()), 'app-update-required'],
        ['object of D missing', startD(readsD, aStorage()), 'draft-verifier-unavailable'],
      ] as const) {
        expect(step.body, name).toMatchObject({ ok: false, error })
        expect(claimOf(step), name).toBeNull()
        expect(roomWrites(step), name).toEqual([])
        expect(downloads([step]).every((call) => call === dDownload), name).toBe(true)
      }
      const step = startD(readsD, { ...dStorage(), ...aStorage() })
      const claim = claimOf(step)
      expect(claim).toMatchObject({ status: 'drafting', replay_pool_hash: dRef.contentHash, settings: { catalogRevision: D } })
      expect((claim?.settings as Row).catalogAdmission).toBe(D)
      expect(downloads([step])).toEqual([dDownload])
      const cpuRows = step.writes
        .filter((write) => write.method === 'POST' && write.table === 'multiplayer_players')
        .flatMap((write) => (Array.isArray(write.body) ? write.body : [write.body]) as Row[])
        .filter((row) => row?.is_cpu === true)
      expect(cpuRows.map((row) => row.slot_number)).toEqual(Array.from({ length: 30 }, (_, index) => index + 3))
      for (const row of cpuRows) expect((row.xi as unknown[]).length, `slot ${row.slot_number}`).toBe(11)
      expect(step.body, JSON.stringify(step.body)).toMatchObject({ ok: true })
    })

    // The Sudamericana row of this tree (src/data/catalogAdmission.ts) allocates D to NEW private
    // rooms only, at their creation. A Sudamericana room that exists keeps what it has, with the object
    // of D readable beside it: a lobby without an admission (created before the row, by a host that
    // does not read D, or after the fallback) starts on A. A room pinned to A is replayed on A's
    // object for every client, above.
    describe('Sudamericana rooms that already exist, with the row of this tree on D', () => {
      it('starts a lobby without an admission on A for a host that reads D: the claim pins A and its digest', () => {
        expect(dRef.contentHash).not.toBe(aRef.contentHash)
        const started = lobby()
        const lobbyA = { ...started.room, competition: 'sudamericana', league: 'sudamericana', mode: 'sudamericana', capacity: 32, settings: {} }
        const [step] = run({
          user, tables: { multiplayer_rooms: [lobbyA], multiplayer_players: started.players }, rpc: reconciled(lobbyA),
          storage: { ...dStorage(), ...aStorage() }, requests: [{ ...start, body: { ...start.body, ...readsD } }],
        })
        const claim = claimOf(step)
        expect(claim, JSON.stringify(step.body)).toMatchObject({ status: 'drafting', replay_pool_hash: aRef.contentHash, settings: { catalogRevision: LEGACY_CATALOG_REVISION } })
        expect((claim?.settings as Row).catalogAdmission).toBeUndefined()
        expect(downloads([step])).toEqual([aDownload])
      })

      // The rollback of the row is a function whose maps no longer have it. Readers, object and pins
      // stay: a D lobby created before the rollback starts on D, and a D room in its draft is judged
      // on the D object and commits its XI verified.
      it('starts a D lobby on D and confirms a D room verified on a function without the row (the rollback)', () => {
        const withoutTheRow = admissionImportMap(dir, 'rollback-d', { bundesliga: BUNDESLIGA_HISTORY_CATALOG_REVISION })
        const started = lobby()
        const lobbyD = { ...started.room, competition: 'sudamericana', league: 'sudamericana', mode: 'sudamericana', capacity: 32, settings: { catalogAdmission: D } }
        const [kickoff] = run({
          user, tables: { multiplayer_rooms: [lobbyD], multiplayer_players: started.players },
          rpc: { ...reconciled(lobbyD), complete_multiplayer_draft_initialization: { body: { id: roomId } } },
          updates: { multiplayer_rooms: { ...lobbyD, players: undefined, status: 'drafting', settings: { catalogRevision: D }, replay_pool_hash: dRef.contentHash } },
          storage: { ...dStorage(), ...aStorage() }, requests: [{ ...start, body: { ...start.body, ...readsD } }],
        }, { importMap: withoutTheRow })
        expect(kickoff.body, JSON.stringify(kickoff.body)).toMatchObject({ ok: true })
        expect(claimOf(kickoff)).toMatchObject({ status: 'drafting', replay_pool_hash: dRef.contentHash, settings: { catalogRevision: D } })
        expect(downloads([kickoff])).toEqual([dDownload])

        const [progress, confirmed] = run({
          now: fixed(), user, tables: { multiplayer_rooms: [dRoom()] }, storage: { ...dStorage(), ...aStorage() },
          rpc: { record_multiplayer_draft_progress: { body: { updated: true, status: 'drafting', draft_status: 'drafting', picks_count: 3 } } },
          requests: [progressD(readsD), confirmD(readsD)],
        }, { importMap: withoutTheRow })
        expect(progress.body).toMatchObject({ ok: true })
        expect(confirmed.body, JSON.stringify(confirmed.body)).toMatchObject({ ok: true, snapshot: { room: { catalogRevision: D } } })
        expect(committed(confirmed)?.p_xi).toEqual(dXI)
        expect(failOpenWarns(confirmed)).toEqual([])
        expect(downloads([progress, confirmed])).toEqual([dDownload])
        expect(roomWrites(confirmed).filter((write) => write.body && ('replay_pool_hash' in write.body || 'settings' in write.body))).toEqual([])
      })
    })
  })

  it('keeps a pre-hash v8 room on canonical A, without treating its replay mismatch as proof', () => {
    const [step] = run({ user, tables: { multiplayer_rooms: [draftingRoom(null)] }, storage: storage(), requests: [confirm(forged())] })
    expect(step.body).toMatchObject({ ok: true, snapshot: { room: { catalogRevision: LEGACY_CATALOG_REVISION } } })
    expect(committed(step)?.p_xi).toEqual(forged())
    const [warn] = failOpenWarns(step)
    expect(JSON.parse(warn.slice(warn.indexOf('{')))).toMatchObject({ reason: 'replay-pool-unrecorded:xi:0' })
  })

  it('rejects a corrupt immutable object without retrying an alias; confirmation stays fail-open', () => {
    const room = { ...draftingRoom(poolHash), settings: { catalogRevision: LEGACY_CATALOG_REVISION } }
    const [step] = run({ user, tables: { multiplayer_rooms: [room] }, storage: storage(partlessPoolFile), requests: [confirm()] })
    expect(step.body).toMatchObject({ ok: true })
    expect(committed(step)?.p_xi).toEqual(xi)
    expect(downloads([step])).toEqual([`GET /storage/v1/object/replay-pools/${legacyBrasileiraoPath}`])
    expect(step.warns.some((line) => line.includes('replay pool identity mismatch'))).toBe(true)
  })

  it('replays the moves of a signed player in the trace: commits the moved XI, refuses a move the draft never offers', () => {
    const confirmWith = (draftOps: unknown[], submitted = movedXI) => ({
      body: { action: 'confirm_draft', code: roomCode, playerId: seatId, playerToken: seatToken, draftOps, xi: submitted, average: 80, clientBuildId: CLIENT_BUILD_ID },
      auth: true,
    })
    // The ledger of the seat already holds the draft up to its first move (draft_progress wrote it).
    const firstMove = movedOps.findIndex((op) => op[0] === 's')
    const room = () => {
      const base = draftingRoom(poolHash)
      return { ...base, players: base.players.map((player) => player.id === seatId ? { ...player, draft_ops: movedOps.slice(0, firstMove + 1) } : player) }
    }
    const one = (request: ReturnType<typeof confirmWith>) => run({ user, tables: { multiplayer_rooms: [room()] }, storage: storage(), requests: [request] })[0]

    expect(movedOps.filter((op) => op[0] === 's').length).toBeGreaterThan(1)
    const honest = one(confirmWith(movedOps))
    expect(honest.body, JSON.stringify(honest.body)).toMatchObject({ ok: true })
    expect(committed(honest)?.p_xi).toEqual(movedXI)
    expect(failOpenWarns(honest)).toEqual([])

    // The XI of the moved draft with the trace of another draft of the seat: the replay gives another eleven.
    const otherTrace = run({ user, tables: { multiplayer_rooms: [draftingRoom(poolHash)] }, storage: storage(), requests: [confirmWith(ops)] })[0]
    expect(String(otherTrace.body.error)).toMatch(/^invalid-confirm-xi:xi:\d+$/)

    // A move with nobody signed, a slot past the formation, and the first move of the ledger left out.
    const illegal = one(confirmWith([...movedOps.slice(0, firstMove + 1), ['s', 0, 11], ...movedOps.slice(firstMove + 1)]))
    expect(illegal.body).toMatchObject({ ok: false, error: 'invalid-confirm-xi:multiplayer:illegal-swap', draftTraceSwap: 1 })
    expect(committed(illegal)).toBeNull()
    const beforeAnySigning = run({ user, tables: { multiplayer_rooms: [draftingRoom(poolHash)] }, storage: storage(), requests: [confirmWith([['s', 0, 1], ...movedOps])] })[0]
    expect(beforeAnySigning.body).toMatchObject({ ok: false, error: 'invalid-confirm-xi:multiplayer:illegal-swap' })
    const withoutTheMove = one(confirmWith(movedOps.filter((_, index) => index !== firstMove)))
    expect(withoutTheMove.body).toMatchObject({ ok: false, error: 'invalid-confirm-xi:ops-prefix' })

    // A malformed move, and a trace past the cap of 80 ops: no trace at all.
    for (const draftOps of [
      [...movedOps, ['s', 0]],
      [...movedOps, ['s', -1, 0]],
      [...movedOps, ...Array.from({ length: 81 - movedOps.length }, () => ['s', 2, 3])],
    ]) {
      const step = one(confirmWith(draftOps))
      expect(step.body).toMatchObject({ ok: false, error: 'invalid-confirm-xi:trace-shape' })
      expect(committed(step)).toBeNull()
    }
  })

  it('writes a progress report with moves to the ledger as sent, and a malformed one as no ops', () => {
    const progress = (draftOps: unknown[]) => ({
      body: { action: 'draft_progress', code: roomCode, playerId: seatId, playerToken: seatToken, picksCount: 3, draftOps, clientBuildId: CLIENT_BUILD_ID },
      auth: true,
    })
    const sent = movedOps.slice(0, movedOps.findIndex((op) => op[0] === 's') + 1)
    const steps = run({
      user,
      tables: { multiplayer_rooms: [draftingRoom(poolHash)] },
      rpc: { record_multiplayer_draft_progress: { body: { updated: true, status: 'drafting', draft_status: 'drafting', picks_count: 3 } } },
      requests: [progress(sent), progress([...sent, ['s', 0]]), progress(Array.from({ length: 81 }, () => ['s', 2, 3]))],
    })
    const ledgerArgs = steps.map((step) => step.rpcCalls.find((call) => call.name === 'record_multiplayer_draft_progress')?.args?.p_draft_ops)
    expect(steps.map((step) => step.body.ok)).toEqual([true, true, true])
    // Every answer says the function replays the move: a client offers it only after reading this.
    expect(steps.map((step) => step.body.draftTraceSwap)).toEqual([1, 1, 1])
    expect(sent.some((op) => op[0] === 's')).toBe(true)
    expect(ledgerArgs).toEqual([sent, null, null])
  })

  const lobby = () => {
    const now = new Date().toISOString()
    const players = [
      { id: seatId, room_id: roomId, auth_user_id: userId, is_cpu: false, guest_token: seatToken, draft_status: 'pending', slot_number: 1, last_seen_at: now, joined_at: now },
      { id: otherSeatId, room_id: roomId, auth_user_id: otherUserId, is_cpu: false, draft_status: 'pending', slot_number: 2, last_seen_at: now, joined_at: now },
    ]
    return {
      room: { ...draftingRoom(null), status: 'lobby', visibility: 'private', host_player_id: seatId, started_at: null, created_at: now, updated_at: now, players },
      players,
    }
  }
  // The client cannot name the pool: a hash in the request is ignored.
  const start = { body: { action: 'start_draft', code: roomCode, playerId: seatId, playerToken: seatToken, replayPoolHash: otherPoolHash, catalogRevision: 'client-choice', clientBuildId: CLIENT_BUILD_ID }, auth: true }
  const claimOf = (step: StepResult) => step.writes.find((write) => write.method === 'PATCH' && write.table === 'multiplayer_rooms' && write.body?.status === 'drafting')?.body ?? null
  const reconciled = (room: Row) => ({ reconcile_multiplayer_room_presence: { body: { ...room, players: undefined } } })

  it('records the hash of the pool in the start_draft claim, computed from the file, before any claim', () => {
    const started = lobby()
    const [step] = run({ user, tables: { multiplayer_rooms: [started.room], multiplayer_players: started.players }, rpc: reconciled(started.room), storage: storage(), requests: [start] })
    expect(claimOf(step)).toMatchObject({ status: 'drafting', replay_pool_hash: poolHash, settings: { catalogRevision: LEGACY_CATALOG_REVISION } })
    const download = step.calls.indexOf(`GET /storage/v1/object/replay-pools/${legacyBrasileiraoPath}`)
    expect(download).toBeGreaterThan(-1)
    expect(download).toBeLessThan(step.calls.indexOf('PATCH /rest/v1/multiplayer_rooms'))

    // No pool: the room is not claimed (it stays in the lobby) and the host can retry.
    const blocked = lobby()
    const [refused] = run({ user, tables: { multiplayer_rooms: [blocked.room], multiplayer_players: blocked.players }, rpc: reconciled(blocked.room), requests: [start] })
    expect(refused.body).toMatchObject({ ok: false, error: 'draft-verifier-unavailable' })
    expect(claimOf(refused)).toBeNull()
    expect(refused.rpcCalls.map((call) => call.name)).not.toContain('rollback_multiplayer_draft_initialization')
  })

  // Production today: Storage holds the alias `v8/<group>.json` and none of the immutable objects of A
  // yet. The alias stands in for A only while its pools hash to A's digest.
  const immutableDownload = `GET /storage/v1/object/replay-pools/${legacyBrasileiraoPath}`
  const aliasDownload = `GET /storage/v1/object/replay-pools/${multiplayerReplayPoolPath('multi-brasileirao', ENGINE_VERSION)}`
  const aliasOnly = (file: string) => ({ [`replay-pools/${multiplayerReplayPoolPath('multi-brasileirao', ENGINE_VERSION)}`]: file })
  // The alias after an upload of other v8 squads: right headers, one rating changed.
  const otherSquadsAlias = () => {
    const path = join(dir, 'other-squads-alias.json')
    const payload = JSON.parse(readFileSync(poolFile, 'utf8'))
    const [key] = Object.keys(payload.pools)
    const [squad, ...rest] = payload.pools[key]
    payload.pools[key] = [{ ...squad, players: squad.players.map((player: Row, index: number) => index === 0 ? { ...player, overall: Number(player.overall) + 1 } : player) }, ...rest]
    writeFileSync(path, JSON.stringify(payload))
    expect(sha256(payload.pools)).not.toBe(poolHash)
    return path
  }

  it('reads A from the alias when the immutable object is missing: a real match, then the cache', () => {
    expect(legacyBrasileiraoPath).not.toBe(multiplayerReplayPoolPath('multi-brasileirao', ENGINE_VERSION))
    const room = { ...draftingRoom(poolHash), settings: { catalogRevision: LEGACY_CATALOG_REVISION } }
    const steps = run({ user, tables: { multiplayer_rooms: [room] }, storage: aliasOnly(poolFile), requests: [confirm(), confirm()] })
    expect(steps.map((step) => step.body.ok)).toEqual([true, true])
    expect(committed(steps[0])?.p_xi).toEqual(xi)
    expect(failOpenWarns(steps[0])).toEqual([])
    expect(steps[0].warns.filter((line) => line.includes('replay pool'))).toEqual([])
    // The immutable key first (not there), then the alias; the second confirm reads neither.
    expect(downloads([steps[0]])).toEqual([immutableDownload, aliasDownload])
    expect(downloads([steps[1]])).toEqual([])
    // A real proof on that pool: a forged XI is refused, not let through as indeterminate.
    const [forgedStep] = run({ user, tables: { multiplayer_rooms: [room] }, storage: aliasOnly(poolFile), requests: [confirm(forged())] })
    expect(forgedStep.body).toMatchObject({ ok: false, error: 'invalid-confirm-xi:xi:0' })
    expect(committed(forgedStep)).toBeNull()
  })

  it('starts a room on the alias of A: the claim pins A and the hash of the alias', () => {
    const started = lobby()
    const [step] = run({ user, tables: { multiplayer_rooms: [started.room], multiplayer_players: started.players }, rpc: reconciled(started.room), storage: aliasOnly(poolFile), requests: [start] })
    expect(claimOf(step)).toMatchObject({ status: 'drafting', replay_pool_hash: poolHash, settings: { catalogRevision: LEGACY_CATALOG_REVISION } })
    expect(downloads([step])).toEqual([immutableDownload, aliasDownload])
  })

  it('refuses to start a room on an alias that is not A, and the room stays in the lobby', () => {
    const blocked = lobby()
    const [step] = run({ user, tables: { multiplayer_rooms: [blocked.room], multiplayer_players: blocked.players }, rpc: reconciled(blocked.room), storage: aliasOnly(otherSquadsAlias()), requests: [start] })
    expect(step.body).toMatchObject({ ok: false, error: 'draft-verifier-unavailable' })
    expect(claimOf(step)).toBeNull()
    expect(step.writes.filter((write) => write.table === 'multiplayer_rooms')).toEqual([])
    expect(downloads([step])).toEqual([immutableDownload, aliasDownload])
    expect(step.warns.some((line) => line.includes('replay pool identity mismatch'))).toBe(true)
  })

  it('keeps the confirmation of a room of A fail-open on an alias that is not A, judged on no other pool', () => {
    const room = { ...draftingRoom(poolHash), settings: { catalogRevision: LEGACY_CATALOG_REVISION } }
    const [step] = run({ user, tables: { multiplayer_rooms: [room] }, storage: aliasOnly(otherSquadsAlias()), requests: [confirm(forged())] })
    // The existing policy: no pool to judge on, so a structurally valid XI is accepted and flagged.
    expect(step.body).toMatchObject({ ok: true, snapshot: { room: { catalogRevision: LEGACY_CATALOG_REVISION } } })
    expect(committed(step)?.p_xi).toEqual(forged())
    expect(failOpenWarns(step)).toEqual([])
    expect(step.warns.some((line) => line.includes('replay pool identity mismatch'))).toBe(true)
    expect(downloads([step])).toEqual([immutableDownload, aliasDownload])
  })
})

// The catalog a new room is admitted on. The release gate of rooms is set to B (or to other rows)
// in a fixture import map; the rows of this tree itself (src/data/catalogAdmission.ts: the
// Bundesliga on E and Sudamericana on D) are tested separately. B is admitted only when this function reads
// and verifies its object at the creation; when Storage answers without it, nothing exists yet, so
// the room is created on A. A room that already exists, found by its request id after an uncertain
// answer, is returned as it is: no second room, no other admission, no fallback.
describe.skipIf(!denoAvailable)('the catalog a new room is admitted on (Deno)', () => {
  const ref = catalogPoolRef('multi-ligue1', POSITION_CATALOG_REVISION)!
  const bBundesligaRef = catalogPoolRef('multi-bundesliga', POSITION_CATALOG_REVISION)!
  const cRef = catalogPoolRef('multi-bundesliga', BUNDESLIGA_HISTORY_CATALOG_REVISION)!
  const E = BUNDESLIGA_POSITIONS_CATALOG_REVISION
  const eRef = catalogPoolRef('multi-bundesliga', E)!
  const dRef = catalogPoolRef('multi-sudamericana', SUDAMERICANA_EXPANSION_CATALOG_REVISION)!
  const capable = { catalogRevisionProtocol: 1, catalogRevisionCapability: POSITION_CATALOG_REVISION }
  // Client capabilities: the released E reader, the build before E (B, C and D), the build before D
  // (#359: B and C), the release of B (81a56dbc), and a client A.
  const readsBCD = { ...capable, catalogRevisionCapabilities: [POSITION_CATALOG_REVISION, BUNDESLIGA_HISTORY_CATALOG_REVISION, SUDAMERICANA_EXPANSION_CATALOG_REVISION] }
  const readsE = { ...readsBCD, catalogRevisionCapabilities: [...readsBCD.catalogRevisionCapabilities, E] }
  const readsBC = { ...capable, catalogRevisionCapabilities: [POSITION_CATALOG_REVISION, BUNDESLIGA_HISTORY_CATALOG_REVISION] }
  const patron = { id: userId, paid: true, paid_until: null, patron_until: '2099-01-01T00:00:00Z', display_name: 'Patrono' }
  const requestId = 'create-ligue1-0001'
  const create = (extra: Row = {}): { auth: boolean; body: Row } => ({ auth: true, body: {
    action: 'create_room', competition: 'ligue1', visibility: 'private', capacity: 18,
    clientBuildId: CLIENT_BUILD_ID, clientRequestId: requestId, ...capable, ...extra,
  } })
  let dir = ''
  let bStorage: Record<string, string> = {}
  let bBundesligaStorage: Record<string, string> = {}
  let cStorage: Record<string, string> = {}
  let eStorage: Record<string, string> = {}
  let dStorage: Record<string, string> = {}
  let allocateB = ''

  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), 'mp-catalog-admission-'))
    const positions = exportPositionCatalog(dir)
    bStorage = { [`replay-pools/${ref.path}`]: join(positions, ref.path) }
    bBundesligaStorage = { [`replay-pools/${bBundesligaRef.path}`]: join(positions, bBundesligaRef.path) }
    cStorage = { [`replay-pools/${cRef.path}`]: join(exportCatalogRevision(dir, BUNDESLIGA_HISTORY_CATALOG_REVISION), cRef.path) }
    dStorage = { [`replay-pools/${dRef.path}`]: join(exportCatalogRevision(dir, SUDAMERICANA_EXPANSION_CATALOG_REVISION), dRef.path) }
    eStorage = { [`replay-pools/${eRef.path}`]: join(exportCatalogRevision(dir, E), eRef.path) }
    allocateB = admissionImportMap(dir, 'allocate-b', { ligue1: POSITION_CATALOG_REVISION })
  }, 240_000)

  afterAll(() => {
    if (dir) rmSync(dir, { recursive: true, force: true })
  })

  const createWith = (options: { storage?: Record<string, string>; rooms?: Row[]; importMap?: string; request?: { body: Row; auth: boolean } }) => run({
    user,
    tables: { profiles: [patron], ...(options.rooms ? { multiplayer_rooms: options.rooms } : {}) },
    rpc: { engine_version_starts_at: { body: STARTED } },
    storage: options.storage ?? {},
    requests: [options.request ?? create()],
  }, { importMap: options.importMap })[0]
  const roomInserts = (step: StepResult) => step.writes.filter((write) => write.method === 'POST' && write.table === 'multiplayer_rooms')
  const bDownload = `GET /storage/v1/object/replay-pools/${ref.path}`
  const storageCalls = (step: StepResult) => step.calls.filter((call) => call.startsWith('GET /storage/v1/object/'))
  const fallbackWarns = (step: StepResult) => step.warns.filter((line) => line.includes('[multiplayer-room] catalog-admission fallback'))

  it('admits B when its object is read and verified before the insert', () => {
    const step = createWith({ storage: bStorage, importMap: allocateB })
    const [insert] = roomInserts(step)
    expect(insert?.body).toMatchObject({ competition: 'ligue1', visibility: 'private', engine_version: 8, settings: { catalogAdmission: ref.revision } })
    expect(step.calls.indexOf(bDownload)).toBeGreaterThan(-1)
    expect(step.calls.indexOf(bDownload)).toBeLessThan(step.calls.indexOf('POST /rest/v1/multiplayer_rooms'))
    expect(fallbackWarns(step)).toEqual([])
  })

  it('creates the room on A when Storage answers without B, before any room, seat, offer or pin exists', () => {
    const corrupt = join(dir, 'corrupt-b.json')
    writeFileSync(corrupt, JSON.stringify({ engineVersion: 8, pool: 'multi-ligue1', pools: {} }))
    for (const [name, storageMap] of [['missing', {}], ['not the registered digest', { [`replay-pools/${ref.path}`]: corrupt }]] as const) {
      const step = createWith({ storage: storageMap, importMap: allocateB })
      // The read of B came first, then the one insert of the room, with no admission (A).
      expect(storageCalls(step), name).toEqual([bDownload])
      expect(step.calls.indexOf(bDownload), name).toBeLessThan(step.calls.indexOf('POST /rest/v1/multiplayer_rooms'))
      const inserts = roomInserts(step)
      expect(inserts, name).toHaveLength(1)
      expect((inserts[0].body?.settings as Row).catalogAdmission, name).toBeUndefined()
      const [warn] = fallbackWarns(step)
      expect(JSON.parse(warn.slice(warn.indexOf('{'))), name).toEqual({ competition: 'ligue1', unavailable: ref.revision, path: ref.path, admitted: LEGACY_CATALOG_REVISION })
    }
  })

  it('reads no B for a client without the B reader, a public room, or the gate of this tree (no Ligue 1 row)', () => {
    for (const [name, step] of [
      ['client A', createWith({ storage: bStorage, importMap: allocateB, request: create({ catalogRevisionCapability: undefined }) })],
      ['public room', createWith({ storage: bStorage, importMap: allocateB, request: create({ visibility: 'public' }) })],
      ['gate of this tree', createWith({ storage: bStorage })],
    ] as const) {
      expect(storageCalls(step), name).toEqual([])
      const inserts = roomInserts(step)
      expect(inserts, name).toHaveLength(1)
      expect((inserts[0].body?.settings as Row).catalogAdmission, name).toBeUndefined()
    }
  })

  it('returns the room an earlier attempt of the request created as it is: no read of B, no second room, no other admission', () => {
    const now = new Date().toISOString()
    const existing = (settings: Row) => ({
      id: roomId, code: roomCode, status: 'lobby', visibility: 'private', competition: 'ligue1', league: 'ligue1', mode: 'roundRobin',
      capacity: 18, seed: 1, engine_version: 8, settings, client_request_id: requestId, creator_auth_user_id: userId,
      host_player_id: null, current_round: 0, live_state: null, replay_pool_hash: null, created_at: now, updated_at: now, started_at: null,
    })
    // An earlier attempt admitted B, and B is unreadable now: the lobby stays B (its start will wait
    // for the object, as above); an earlier attempt that fell back to A stays A with B readable again.
    for (const [name, settings, storageMap] of [
      ['B lobby, B unreadable now', { catalogAdmission: ref.revision }, {}],
      ['A lobby, B readable now', {}, bStorage],
    ] as const) {
      const step = createWith({ storage: storageMap, importMap: allocateB, rooms: [existing(settings)] })
      expect(storageCalls(step), name).toEqual([])
      expect(roomInserts(step), name).toEqual([])
      // The request went on with that room: the seat is claimed in it.
      expect(step.rpcCalls.find((call) => call.name === 'claim_multiplayer_room_seat')?.args, name).toMatchObject({ p_room_id: roomId })
      for (const write of step.writes.filter((entry) => entry.table === 'multiplayer_rooms' && entry.body?.settings)) {
        expect((write.body!.settings as Row).catalogAdmission, name).toBe((settings as Row).catalogAdmission)
      }
      expect(fallbackWarns(step), name).toEqual([])
    }
  })

  // Revision C (the Bundesliga with its history) is admitted only to a private Bundesliga room
  // whose host lists C among the revisions it reads, after its own object was read and verified.
  describe('revision C (v8-bundesliga-history)', () => {
    const readsC = { catalogRevisionProtocol: 1, catalogRevisionCapability: POSITION_CATALOG_REVISION, catalogRevisionCapabilities: [POSITION_CATALOG_REVISION, BUNDESLIGA_HISTORY_CATALOG_REVISION] }
    const bundesliga = (extra: Row = {}) => create({ competition: 'bundesliga', ...readsC, ...extra })
    const cDownload = `GET /storage/v1/object/replay-pools/${cRef.path}`
    const bBundesligaDownload = `GET /storage/v1/object/replay-pools/${bBundesligaRef.path}`
    const admission = (step: StepResult) => {
      const inserts = roomInserts(step)
      expect(inserts).toHaveLength(1)
      return (inserts[0].body?.settings as Row).catalogAdmission
    }
    let allocateC = ''
    let allocateBoth = ''
    let allocateCToLigue1 = ''
    let allocateSplit = ''
    beforeAll(() => {
      allocateC = admissionImportMap(dir, 'allocate-c', { bundesliga: BUNDESLIGA_HISTORY_CATALOG_REVISION })
      allocateBoth = admissionImportMap(dir, 'allocate-b-c', { ligue1: POSITION_CATALOG_REVISION, bundesliga: BUNDESLIGA_HISTORY_CATALOG_REVISION })
      allocateCToLigue1 = admissionImportMap(dir, 'allocate-c-ligue1', { ligue1: BUNDESLIGA_HISTORY_CATALOG_REVISION })
      allocateSplit = admissionImportMap(dir, 'allocate-split', { bundesliga: { classic: BUNDESLIGA_HISTORY_CATALOG_REVISION, stars: POSITION_CATALOG_REVISION } })
    })

    it('admits C for a private Bundesliga room of a C reader, after reading its object before the insert', () => {
      const step = createWith({ storage: cStorage, importMap: allocateC, request: bundesliga() })
      const [insert] = roomInserts(step)
      expect(insert?.body).toMatchObject({ competition: 'bundesliga', visibility: 'private', engine_version: 8, settings: { catalogAdmission: BUNDESLIGA_HISTORY_CATALOG_REVISION } })
      expect(storageCalls(step)).toEqual([cDownload])
      expect(step.calls.indexOf(cDownload)).toBeLessThan(step.calls.indexOf('POST /rest/v1/multiplayer_rooms'))
      expect(fallbackWarns(step)).toEqual([])
    })

    it('reads no C for a reader of B only, a client A, a public room, or a Ligue 1 room', () => {
      for (const [name, step] of [
        ['legacy B field only', createWith({ storage: cStorage, importMap: allocateC, request: bundesliga({ catalogRevisionCapabilities: undefined }) })],
        ['list without C', createWith({ storage: cStorage, importMap: allocateC, request: bundesliga({ catalogRevisionCapabilities: [POSITION_CATALOG_REVISION] }) })],
        ['client A', createWith({ storage: cStorage, importMap: allocateC, request: bundesliga({ catalogRevisionCapability: undefined, catalogRevisionCapabilities: undefined }) })],
        ['C without protocol 1', createWith({ storage: cStorage, importMap: allocateC, request: bundesliga({ catalogRevisionProtocol: undefined }) })],
        ['public room', createWith({ storage: cStorage, importMap: allocateC, request: bundesliga({ visibility: 'public' }) })],
        // The Bundesliga row never reaches another competition.
        ['Ligue 1 room', createWith({ storage: { ...cStorage, ...bStorage }, importMap: allocateC, request: create(readsC) })],
        // C has no catalog of Ligue 1: its row there allocates A.
        ['C row on Ligue 1', createWith({ storage: { ...cStorage, ...bStorage }, importMap: allocateCToLigue1, request: create(readsC) })],
      ] as const) {
        expect(storageCalls(step), name).toEqual([])
        expect(admission(step), name).toBeUndefined()
        expect(fallbackWarns(step), name).toEqual([])
      }
    })

    it('gives each competition of a map with two rows its own revision', () => {
      const storageMap = { ...bStorage, ...cStorage }
      const ligue1 = createWith({ storage: storageMap, importMap: allocateBoth, request: create(readsC) })
      expect(admission(ligue1)).toBe(POSITION_CATALOG_REVISION)
      expect(storageCalls(ligue1)).toEqual([bDownload])
      const germany = createWith({ storage: storageMap, importMap: allocateBoth, request: bundesliga() })
      expect(admission(germany)).toBe(BUNDESLIGA_HISTORY_CATALOG_REVISION)
      expect(storageCalls(germany)).toEqual([cDownload])
      // A B-only client of the same map: B in Ligue 1, A in the Bundesliga (it does not read C).
      const bOnlyGermany = createWith({ storage: storageMap, importMap: allocateBoth, request: bundesliga({ catalogRevisionCapabilities: undefined }) })
      expect(admission(bOnlyGermany)).toBeUndefined()
      expect(storageCalls(bOnlyGermany)).toEqual([])
    })

    it('reads the row of each draft of a split row: B for a Stars room, C for a Classic one', () => {
      const storageMap = { ...bBundesligaStorage, ...cStorage }
      const stars = createWith({ storage: storageMap, importMap: allocateSplit, request: bundesliga({ stars: true }) })
      expect(admission(stars)).toBe(POSITION_CATALOG_REVISION)
      expect((roomInserts(stars)[0].body?.settings as Row).stars).toBe(true)
      expect(storageCalls(stars)).toEqual([bBundesligaDownload])
      const classic = createWith({ storage: storageMap, importMap: allocateSplit, request: bundesliga() })
      expect(admission(classic)).toBe(BUNDESLIGA_HISTORY_CATALOG_REVISION)
      expect(storageCalls(classic)).toEqual([cDownload])
      // A client of the release of B gets the Stars row (B) and A for the Classic row (C).
      const bOnly = { catalogRevisionCapabilities: undefined }
      expect(admission(createWith({ storage: storageMap, importMap: allocateSplit, request: bundesliga({ ...bOnly, stars: true }) }))).toBe(POSITION_CATALOG_REVISION)
      expect(admission(createWith({ storage: storageMap, importMap: allocateSplit, request: bundesliga(bOnly) }))).toBeUndefined()
    })

    it('creates the room on A, with the fallback log, when Storage answers without C', () => {
      const corrupt = join(dir, 'corrupt-c.json')
      writeFileSync(corrupt, JSON.stringify({ engineVersion: 8, pool: 'multi-bundesliga', pools: {} }))
      // B's Bundesliga object at C's key: right headers, another digest.
      const otherRevision = bBundesligaStorage[`replay-pools/${bBundesligaRef.path}`]
      for (const [name, storageMap] of [
        ['missing', bBundesligaStorage],
        ['corrupt', { [`replay-pools/${cRef.path}`]: corrupt }],
        ['B content at the key of C', { [`replay-pools/${cRef.path}`]: otherRevision }],
      ] as const) {
        const step = createWith({ storage: storageMap, importMap: allocateC, request: bundesliga() })
        expect(storageCalls(step), name).toEqual([cDownload])
        expect(step.calls.indexOf(cDownload), name).toBeLessThan(step.calls.indexOf('POST /rest/v1/multiplayer_rooms'))
        expect(admission(step), name).toBeUndefined()
        const [warn] = fallbackWarns(step)
        expect(JSON.parse(warn.slice(warn.indexOf('{'))), name).toEqual({ competition: 'bundesliga', unavailable: BUNDESLIGA_HISTORY_CATALOG_REVISION, path: cRef.path, admitted: LEGACY_CATALOG_REVISION })
      }
    })
  })

  // The function of this tree as it is, with no fixture: src/data/catalogAdmission.ts has the
  // Bundesliga on E for new private rooms, Classic and Stars (and the Copa Sudamericana on D, below).
  describe('the rows of this tree: the Bundesliga on E in new private rooms', () => {
    const bundesliga = (extra: Row = {}) => create({ competition: 'bundesliga', ...readsE, ...extra })
    const eDownload = `GET /storage/v1/object/replay-pools/${eRef.path}`
    const settingsOf = (step: StepResult) => {
      const inserts = roomInserts(step)
      expect(inserts).toHaveLength(1)
      return inserts[0].body?.settings as Row
    }
    // Everything a creation could leave behind: a row of a room or of a seat, and the seat claim.
    const roomOrSeatWrite = (call: string) => /^(POST|PATCH|PUT|DELETE) \/rest\/v1\/(multiplayer_rooms|multiplayer_players)\b/.test(call) || call === 'POST /rest/v1/rpc/claim_multiplayer_room_seat'

    it('admits E for a new private Bundesliga room of an E reader, Classic and Stars, after reading the E object', () => {
      for (const stars of [false, true]) {
        const step = createWith({ storage: eStorage, request: bundesliga(stars ? { stars: true } : {}) })
        expect(roomInserts(step)[0]?.body, `stars=${stars}`).toMatchObject({ competition: 'bundesliga', league: 'bundesliga', visibility: 'private', engine_version: 8 })
        expect(settingsOf(step).catalogAdmission, `stars=${stars}`).toBe(E)
        expect(settingsOf(step).stars, `stars=${stars}`).toBe(stars ? true : undefined)
        expect(storageCalls(step), `stars=${stars}`).toEqual([eDownload])
        expect(step.calls.slice(0, step.calls.indexOf(eDownload)).filter(roomOrSeatWrite), `stars=${stars}`).toEqual([])
        expect(fallbackWarns(step), `stars=${stars}`).toEqual([])
      }
    })

    it('creates the room on A when the E object is not in Storage: the read comes before any room or seat write', () => {
      // Even with the previous C object readable, fallback is A, not C.
      for (const stars of [false, true]) {
        const step = createWith({ storage: { ...bBundesligaStorage, ...cStorage }, request: bundesliga(stars ? { stars: true } : {}) })
        expect(storageCalls(step), `stars=${stars}`).toEqual([eDownload])
        expect(step.calls.slice(0, step.calls.indexOf(eDownload)).filter(roomOrSeatWrite), `stars=${stars}`).toEqual([])
        // One room, with no admission (A) and no pin or hash of any catalog.
        const [insert] = roomInserts(step)
        expect(settingsOf(step).stars, `stars=${stars}`).toBe(stars ? true : undefined)
        expect(settingsOf(step).catalogAdmission, `stars=${stars}`).toBeUndefined()
        expect(settingsOf(step).catalogRevision, `stars=${stars}`).toBeUndefined()
        expect(insert.body?.replay_pool_hash ?? null, `stars=${stars}`).toBeNull()
        const [warn] = fallbackWarns(step)
        expect(JSON.parse(warn.slice(warn.indexOf('{'))), `stars=${stars}`).toEqual({ competition: 'bundesliga', unavailable: E, path: eRef.path, admitted: LEGACY_CATALOG_REVISION })
      }
    })

    it('keeps on A a new Bundesliga room that is public or whose host does not read E, without asking Storage', () => {
      for (const [name, step] of [
        ['public room', createWith({ storage: eStorage, request: bundesliga({ visibility: 'public' }) })],
        ['public Stars room', createWith({ storage: eStorage, request: bundesliga({ visibility: 'public', stars: true }) })],
        ['reader of B, C and D', createWith({ storage: { ...eStorage, ...cStorage }, request: bundesliga(readsBCD) })],
        // An older host still creates its own legacy room.
        ['reader of B only', createWith({ storage: { ...eStorage, ...bBundesligaStorage }, request: bundesliga({ catalogRevisionCapabilities: undefined }) })],
        ['client A', createWith({ storage: eStorage, request: bundesliga({ catalogRevisionCapability: undefined, catalogRevisionCapabilities: undefined }) })],
      ] as const) {
        expect(storageCalls(step), name).toEqual([])
        expect(settingsOf(step).catalogAdmission, name).toBeUndefined()
        expect(fallbackWarns(step), name).toEqual([])
      }
    })

    // The competitions without a row (the Bundesliga and the Copa Sudamericana have one), for a host
    // that reads every revision, with objects B–E in Storage.
    it('keeps a new private room of every competition without a row on A, Classic and Stars, with B–E readable', () => {
      const others = (Object.keys(MULTIPLAYER_ROOM_SIZES) as MultiplayerCompetition[]).filter((competition) => competition !== 'bundesliga' && competition !== 'sudamericana' && competition !== 'weekend')
      expect(others).toHaveLength(17)
      const requests = others.flatMap((competition, index) => [false, true].map((stars) => create({
        competition, capacity: MULTIPLAYER_ROOM_SIZES[competition][0], clientRequestId: `create-other-${index}-${stars ? 'stars' : 'classic'}`, ...readsE, ...(stars ? { stars: true } : {}),
      })))
      const steps = run({ user, tables: { profiles: [patron] }, rpc: { engine_version_starts_at: { body: STARTED } }, storage: { ...cStorage, ...eStorage, ...dStorage, ...bStorage, ...bBundesligaStorage }, requests })
      expect(steps).toHaveLength(34)
      steps.forEach((step, index) => {
        const name = `${requests[index].body.competition} stars=${requests[index].body.stars === true}`
        expect(roomInserts(step)[0]?.body, `${name}: ${JSON.stringify(step.body)}`).toMatchObject({ competition: requests[index].body.competition, visibility: 'private', engine_version: 8 })
        expect(settingsOf(step).catalogAdmission, name).toBeUndefined()
        expect(storageCalls(step), name).toEqual([])
        expect(fallbackWarns(step), name).toEqual([])
      })
    })

    // The queue and the Arena open their rooms through the same createRoom, as public rooms; the
    // Weekend League opens its own in SQL (enter_weekend_league). None of them reads the map, whatever
    // the competition of the moment: every competition the queue plays in 8 hours of slots (the whole
    // rotation) and every day of the Arena cycle.
    it('never admits a room of the queue, of the Arena or of the Weekend League on a non-legacy catalog, even for a reader of E', () => {
      const everyObject = { ...cStorage, ...dStorage, ...eStorage }
      const base = Date.parse('2026-12-01T15:30:00.000Z')
      // The first moment of each competition of the queue, walking 24 slots from the base.
      const queued = new Map<string, number>()
      for (let now = base, slot = 0; slot < 24; slot++, now = quickPlaySlot(now).endsAt) {
        if (!queued.has(quickPlaySlot(now).competition)) queued.set(quickPlaySlot(now).competition, now)
      }
      expect(queued.size).toBeGreaterThanOrEqual(6)
      // The queue plays the Copa Sudamericana: its room there is a public room of A.
      expect([...queued.keys()]).toEqual(expect.arrayContaining(['sudamericana', 'bundesliga']))
      for (const [competition, now] of queued) {
        const [step] = run({ now: new Date(now).toISOString(), user, filterTables: true, rpc: queueOpen, tables: { profiles: [patron] }, storage: everyObject, requests: [enterQuick(readsE)] })
        const inserted = insertedRooms(step)
        const name = `queue ${competition}`
        expect(inserted.length, name).toBeGreaterThan(0)
        for (const room of inserted) {
          expect(room, name).toMatchObject({ competition, visibility: 'public' })
          expect((room.settings as Row).catalogAdmission, name).toBeUndefined()
        }
        expect(storageCalls(step), name).toEqual([])
      }
      // 12h30 in Brasília, inside an Arena window, on each day of the cycle of its competitions.
      const days = Array.from({ length: MULTIPLAYER_DAILY_COMPETITIONS.length }, (_, index) => base + index * 86_400_000)
      expect(new Set(days.map((now) => multiplayerDailyChallenge(now).competition))).toEqual(new Set(MULTIPLAYER_DAILY_COMPETITIONS))
      for (const now of days) {
        expect(isMultiplayerDailyWindowOpen(now)).toBe(true)
        const rpc = { engine_version_starts_at: { body: STARTED }, list_public_multiplayer_rooms: { body: { rooms: [], activeRooms: [] } } }
        const [step] = run({ now: new Date(now).toISOString(), user, tables: { profiles: [patron] }, rpc, storage: everyObject, requests: [{ auth: true, body: { action: 'enter_daily', clientBuildId: CLIENT_BUILD_ID, ...readsE } }] })
        const inserted = insertedRooms(step)
        const name = `Arena ${multiplayerDailyChallenge(now).competition}`
        expect(inserted.length, `${name}: ${JSON.stringify(step.body)}`).toBeGreaterThan(0)
        for (const room of inserted) {
          expect(room, name).toMatchObject({ competition: multiplayerDailyChallenge(now).competition, visibility: 'public' })
          expect((room.settings as Row).catalogAdmission, name).toBeUndefined()
        }
        expect(storageCalls(step), name).toEqual([])
      }
      const [weekend] = run({ user, rpc: watchRpc, storage: everyObject, requests: [enterWeekend(readsE)] })
      expect(weekend.body).toMatchObject({ ok: true, weekendWatchCode: 'WATCH1' })
      expect(JSON.stringify(weekendRpcArgs(weekend))).not.toMatch(/catalog/i)
      expect(insertedRooms(weekend)).toEqual([])
      expect(storageCalls(weekend)).toEqual([])
      // create_room cannot open a Weekend room at all.
      const [direct] = run({ user, tables: { profiles: [patron] }, rpc: { engine_version_starts_at: { body: STARTED } }, storage: everyObject, requests: [create({ competition: 'weekend', capacity: 32, ...readsE })] })
      expect(direct.body).toMatchObject({ ok: false, error: 'weekend-queue-only' })
      expect(direct.writes).toEqual([])
    })

    describe('after presence reconciliation reopens an interrupted kickoff', () => {
      const aRef = catalogPoolRef('multi-bundesliga', LEGACY_CATALOG_REVISION)!
      const kickoff = { auth: true, body: { action: 'start_draft', code: roomCode, playerId: seatId, playerToken: seatToken, clientBuildId: CLIENT_BUILD_ID } }
      const joinRoom = { auth: true, body: { action: 'join_room', code: roomCode, clientBuildId: CLIENT_BUILD_ID, clientPlatform: 'web' } }
      const recovered = (pin: string, hash: string, admission?: string) => {
        const now = new Date().toISOString()
        const players = [
          { id: seatId, auth_user_id: userId, guest_token: seatToken },
          { id: '66666666-6666-4666-8666-666666666666', auth_user_id: otherUserId },
        ].map((player, index) => ({ ...player, room_id: roomId, slot_number: index + 1, is_cpu: false, draft_status: 'joined', joined_at: now, last_seen_at: now }))
        // 0106 removes the claim and started_at, not the pin or hash. Older writers removed
        // the admission when claiming, so some recovered rooms only have the pin and hash.
        return {
          id: roomId, code: roomCode, engine_version: 8, competition: 'bundesliga', league: 'bundesliga', mode: 'league', capacity: 18,
          status: 'lobby', visibility: 'private', host_player_id: seatId, current_round: 0, started_at: null,
          created_at: now, updated_at: now, replay_pool_hash: hash, players,
          settings: { catalogRevision: pin, ...(admission === undefined ? {} : { catalogAdmission: admission }) },
        }
      }
      let aPool = ''
      let rollbackMap = ''
      beforeAll(() => {
        const out = join(dir, 'recovered-legacy-bundesliga')
        execFileSync(process.execPath, ['scripts/build-engine-bundle.mjs', '--skip-engine', '--export-replay-pools', '--engine-version=8', `--out-dir=${out}`], { stdio: 'pipe' })
        aPool = join(out, 'v8/multi-bundesliga.json')
        rollbackMap = admissionImportMap(dir, 'rollback-bundesliga-only', { sudamericana: SUDAMERICANA_EXPANSION_CATALOG_REVISION })
      }, 120_000)

      const inLobby = (room: ReturnType<typeof recovered>, requests: Array<{ auth?: boolean; body: Row }>, storage: Record<string, string> = {}, importMap?: string) => run({
        user, tables: { multiplayer_rooms: [room], multiplayer_players: room.players }, storage, requests,
        rpc: { reconcile_multiplayer_room_presence: { body: { ...room, players: undefined } } },
      }, { importMap })

      it.each(['retained admission', 'old E pin', 'old C pin', 'A control', 'allocation reverted'])('reuses the exact object on retry: %s', (arm) => {
        const ref = arm === 'A control' ? aRef : arm === 'old C pin' ? cRef : eRef
        const room = recovered(ref.revision, ref.contentHash, arm === 'retained admission' || arm === 'allocation reverted' ? E : undefined)
        const identity = arm === 'A control' ? {} : readsE
        const storage = { [`replay-pools/${aRef.path}`]: aPool, ...eStorage, ...cStorage }
        const [step] = inLobby(room, [{ ...kickoff, body: { ...kickoff.body, ...identity } }], storage, arm === 'allocation reverted' ? rollbackMap : undefined)
        expect(storageCalls(step)).toEqual([`GET /storage/v1/object/replay-pools/${ref.path}`])
        const claim = step.writes.find((write) => write.table === 'multiplayer_rooms' && write.body?.status === 'drafting')
        expect(claim?.body).toMatchObject({ replay_pool_hash: ref.contentHash, settings: { catalogRevision: ref.revision } })
        expect((claim?.body?.settings as Row).catalogAdmission).toBe(room.settings.catalogAdmission)
      })

      it('allocates a new room on A after removing only the Bundesliga row, even with the E object readable', () => {
        const step = createWith({ storage: eStorage, request: bundesliga(), importMap: rollbackMap })
        expect(settingsOf(step).catalogAdmission).toBeUndefined()
        expect(storageCalls(step)).toEqual([])
      })

      it('advertises a recovered E pin as the lobby admission and refuses a client without E before any claim', () => {
        const [snapshot, refused] = inLobby(recovered(E, eRef.contentHash), [{ body: { action: 'get_room', code: roomCode } }, {
          ...joinRoom, body: { ...joinRoom.body, ...readsBCD },
        }])
        expect(snapshot.body).toMatchObject({ ok: true, snapshot: { room: { status: 'lobby', catalogAdmission: E } } })
        expect(refused.body).toMatchObject({ ok: false, error: 'app-update-required' })
        expect(refused.rpcCalls.some((call) => call.name === 'claim_multiplayer_room_seat')).toBe(false)
        expect(refused.writes).toEqual([])
      })

      it.each(['old E pin with an A digest', 'E admission with an A digest', 'different admission and pin'])('refuses without a write: %s', (arm) => {
        const hash = arm === 'different admission and pin' ? eRef.contentHash : aRef.contentHash
        const admission = arm === 'old E pin with an A digest' ? undefined : arm === 'different admission and pin' ? cRef.revision : E
        const room = recovered(E, hash, admission)
        for (const step of inLobby(room, [joinRoom, kickoff].map((request) => ({ ...request, body: { ...request.body, ...readsE } })), eStorage)) {
          expect(step.body).toMatchObject({ ok: false, error: 'catalog-pool-unavailable' })
          expect(storageCalls(step)).toEqual([])
          expect(step.rpcCalls.some((call) => call.name === 'claim_multiplayer_room_seat')).toBe(false)
          expect(step.writes).toEqual([])
        }
      })
    })

    // The lobby the function of this tree creates, then a client that does not read E at its door.
    it('refuses a client without the E reader in the lobby it created, with app-update-required and no seat', () => {
      const [insert] = roomInserts(createWith({ storage: eStorage, request: bundesliga() }))
      expect((insert.body?.settings as Row).catalogAdmission).toBe(E)
      const now = new Date().toISOString()
      const hostSeatId = '66666666-6666-4666-8666-666666666666'
      const host = { id: hostSeatId, room_id: roomId, auth_user_id: otherUserId, is_cpu: false, draft_status: 'pending', slot_number: 1, last_seen_at: now, joined_at: now }
      const mine = { id: seatId, room_id: roomId, auth_user_id: userId, is_cpu: false, draft_status: 'pending', slot_number: 2, last_seen_at: now, joined_at: now }
      const lobbyE = {
        ...insert.body, id: roomId, code: roomCode, status: 'lobby', host_player_id: hostSeatId, creator_auth_user_id: otherUserId,
        current_round: 0, live_state: null, replay_pool_hash: null, started_at: null, created_at: now, updated_at: now, players: [host],
      }
      const joinAs = (identity: object) => run({
        user,
        tables: { multiplayer_rooms: [lobbyE] },
        rpc: {
          claim_multiplayer_room_seat: { body: mine },
          reconcile_multiplayer_room_presence: { body: { ...lobbyE, players: undefined } },
          mp_room_live_rooms: { body: [{ hosts_directory_room: false, directory_joined: 0, legacy_joined: 0 }] },
        },
        storage: eStorage,
        requests: [{ auth: true, body: { action: 'join_room', code: roomCode, clientBuildId: CLIENT_BUILD_ID, clientPlatform: 'web', ...identity } }],
      })[0]
      const claims = (step: StepResult) => step.rpcCalls.filter((call) => call.name === 'claim_multiplayer_room_seat')
      for (const [name, identity] of [
        ['reader of B, C and D', readsBCD],
        ['reader of B only (81a56dbc)', { catalogRevisionProtocol: 1, catalogRevisionCapability: POSITION_CATALOG_REVISION }],
        ['client A', { catalogRevisionProtocol: 1, engineFingerprint: ENGINE_FINGERPRINT }],
        ['client before the pins', {}],
      ] as const) {
        const step = joinAs(identity)
        expect(step.body, name).toMatchObject({ ok: false, error: 'app-update-required' })
        expect(claims(step), name).toEqual([])
        expect(step.writes, name).toEqual([])
        expect(storageCalls(step), name).toEqual([])
      }
      const seated = joinAs(readsE)
      expect(seated.body, JSON.stringify(seated.body)).toMatchObject({ ok: true, session: { roomCode, playerId: seatId } })
      expect(claims(seated)).toHaveLength(1)
    })
  })

  // Revision D (the expanded Sudamericana) is admitted only to a private Sudamericana room whose host
  // lists D among the revisions it reads, after its own object was read and verified.
  describe('revision D (v8-sudamericana-expansion)', () => {
    const D = SUDAMERICANA_EXPANSION_CATALOG_REVISION
    const readsD = readsBCD
    const sudamericana = (extra: Row = {}) => create({ competition: 'sudamericana', capacity: 32, ...readsD, ...extra })
    const dDownload = `GET /storage/v1/object/replay-pools/${dRef.path}`
    const admission = (step: StepResult) => {
      const inserts = roomInserts(step)
      expect(inserts).toHaveLength(1)
      return (inserts[0].body?.settings as Row).catalogAdmission
    }
    let allocateD = ''
    let allocateDToLibertadores = ''
    let allocateCAndD = ''
    let allocateCOnly = ''
    beforeAll(() => {
      allocateD = admissionImportMap(dir, 'allocate-d', { sudamericana: D })
      allocateDToLibertadores = admissionImportMap(dir, 'allocate-d-libertadores', { libertadores: D })
      allocateCAndD = admissionImportMap(dir, 'allocate-c-d', { bundesliga: BUNDESLIGA_HISTORY_CATALOG_REVISION, sudamericana: D })
      // The maps of the release before the row of D (and of its rollback): the Bundesliga on C only.
      allocateCOnly = admissionImportMap(dir, 'allocate-c-only', { bundesliga: BUNDESLIGA_HISTORY_CATALOG_REVISION })
    })

    it('admits D for a private Sudamericana room of a D reader, after reading its object before the insert', () => {
      const step = createWith({ storage: dStorage, importMap: allocateD, request: sudamericana() })
      const [insert] = roomInserts(step)
      expect(insert?.body).toMatchObject({ competition: 'sudamericana', visibility: 'private', engine_version: 8, settings: { catalogAdmission: D } })
      expect(storageCalls(step)).toEqual([dDownload])
      expect(step.calls.indexOf(dDownload)).toBeLessThan(step.calls.indexOf('POST /rest/v1/multiplayer_rooms'))
      expect(fallbackWarns(step)).toEqual([])
    })

    it('reads no D for the build published before D (B, C), a client A, a public room, another competition or a tree without the row', () => {
      for (const [name, step] of [
        ['published build (B, C)', createWith({ storage: dStorage, importMap: allocateD, request: sudamericana({ catalogRevisionCapabilities: [POSITION_CATALOG_REVISION, BUNDESLIGA_HISTORY_CATALOG_REVISION] }) })],
        ['client A', createWith({ storage: dStorage, importMap: allocateD, request: sudamericana({ catalogRevisionCapability: undefined, catalogRevisionCapabilities: undefined }) })],
        ['D without protocol 1', createWith({ storage: dStorage, importMap: allocateD, request: sudamericana({ catalogRevisionProtocol: undefined }) })],
        ['public room', createWith({ storage: dStorage, importMap: allocateD, request: sudamericana({ visibility: 'public' }) })],
        // D has no Libertadores: its row there allocates A.
        ['D row on the Libertadores', createWith({ storage: dStorage, importMap: allocateDToLibertadores, request: create({ competition: 'libertadores', capacity: 32, ...readsD }) })],
        // The release before the row, and the rollback of the row: every new Sudamericana room is A.
        ['a tree without the row', createWith({ storage: { ...dStorage, ...cStorage }, importMap: allocateCOnly, request: sudamericana() })],
      ] as const) {
        expect(storageCalls(step), name).toEqual([])
        expect(roomInserts(step), `${name}: ${JSON.stringify(step.body)}`).toHaveLength(1)
        expect(admission(step), name).toBeUndefined()
        expect(fallbackWarns(step), name).toEqual([])
      }
    })

    it('gives the Sudamericana and the Bundesliga their own rows of one map', () => {
      const cRefHere = catalogPoolRef('multi-bundesliga', BUNDESLIGA_HISTORY_CATALOG_REVISION)!
      const storageMap = { ...dStorage, ...cStorage }
      const southAmerica = createWith({ storage: storageMap, importMap: allocateCAndD, request: sudamericana() })
      expect(admission(southAmerica)).toBe(D)
      expect(storageCalls(southAmerica)).toEqual([dDownload])
      const germany = createWith({ storage: storageMap, importMap: allocateCAndD, request: create({ competition: 'bundesliga', ...readsD }) })
      expect(admission(germany)).toBe(BUNDESLIGA_HISTORY_CATALOG_REVISION)
      expect(storageCalls(germany)).toEqual([`GET /storage/v1/object/replay-pools/${cRefHere.path}`])
      // The published build (B, C) gets C in the Bundesliga and A in the Sudamericana.
      const bc = { catalogRevisionCapabilities: [POSITION_CATALOG_REVISION, BUNDESLIGA_HISTORY_CATALOG_REVISION] }
      expect(admission(createWith({ storage: storageMap, importMap: allocateCAndD, request: sudamericana(bc) }))).toBeUndefined()
      expect(admission(createWith({ storage: storageMap, importMap: allocateCAndD, request: create({ competition: 'bundesliga', ...readsD, ...bc }) }))).toBe(BUNDESLIGA_HISTORY_CATALOG_REVISION)
    })

    // The queue opens public rooms through createRoom and never reads the map: even with a D row for
    // the Sudamericana and a D reader, every competition of 24 slots of the rotation stays on A.
    it('never admits a room of the queue on D, even with a Sudamericana row and a D reader', () => {
      const base = Date.parse('2026-12-01T15:30:00.000Z')
      const queued = new Map<string, number>()
      for (let now = base, slot = 0; slot < 24; slot++, now = quickPlaySlot(now).endsAt) {
        if (!queued.has(quickPlaySlot(now).competition)) queued.set(quickPlaySlot(now).competition, now)
      }
      expect(queued.size).toBeGreaterThanOrEqual(6)
      for (const [competition, now] of queued) {
        const [step] = run({ now: new Date(now).toISOString(), user, filterTables: true, rpc: queueOpen, tables: { profiles: [patron] }, storage: dStorage, requests: [enterQuick(readsD)] }, { importMap: allocateD })
        const inserted = insertedRooms(step)
        const name = `queue ${competition}`
        expect(inserted.length, `${name}: ${JSON.stringify(step.body)}`).toBeGreaterThan(0)
        for (const room of inserted) {
          expect(room, name).toMatchObject({ competition, visibility: 'public' })
          expect((room.settings as Row).catalogAdmission, name).toBeUndefined()
        }
        expect(storageCalls(step), name).toEqual([])
      }
    })

    it('creates the room on A, with the fallback log, when Storage answers without D', () => {
      const corrupt = join(dir, 'corrupt-d.json')
      writeFileSync(corrupt, JSON.stringify({ engineVersion: 8, pool: 'multi-sudamericana', pools: {} }))
      for (const [name, storageMap] of [
        ['missing', {}],
        ['corrupt', { [`replay-pools/${dRef.path}`]: corrupt }],
        ['C content at the key of D', { [`replay-pools/${dRef.path}`]: cStorage[`replay-pools/${cRef.path}`] }],
      ] as const) {
        const step = createWith({ storage: storageMap, importMap: allocateD, request: sudamericana() })
        expect(storageCalls(step), name).toEqual([dDownload])
        expect(step.calls.indexOf(dDownload), name).toBeLessThan(step.calls.indexOf('POST /rest/v1/multiplayer_rooms'))
        expect(admission(step), name).toBeUndefined()
        const [warn] = fallbackWarns(step)
        expect(JSON.parse(warn.slice(warn.indexOf('{'))), name).toEqual({ competition: 'sudamericana', unavailable: D, path: dRef.path, admitted: LEGACY_CATALOG_REVISION })
      }
    })
  })

  // The function of this tree as it is, with no fixture: src/data/catalogAdmission.ts has the Copa
  // Sudamericana on D for new private rooms, Classic and Stars, beside the Bundesliga on E.
  describe('the rows of this tree: the Sudamericana on D in new private rooms', () => {
    const D = SUDAMERICANA_EXPANSION_CATALOG_REVISION
    const sudamericana = (extra: Row = {}) => create({ competition: 'sudamericana', capacity: 32, ...readsBCD, ...extra })
    const dDownload = `GET /storage/v1/object/replay-pools/${dRef.path}`
    const eDownload = `GET /storage/v1/object/replay-pools/${eRef.path}`
    const settingsOf = (step: StepResult) => {
      const inserts = roomInserts(step)
      expect(inserts, JSON.stringify(step.body)).toHaveLength(1)
      return inserts[0].body?.settings as Row
    }
    // Everything a creation could leave behind: a row of a room or of a seat, and the seat claim.
    const roomOrSeatWrite = (call: string) => /^(POST|PATCH|PUT|DELETE) \/rest\/v1\/(multiplayer_rooms|multiplayer_players)\b/.test(call) || call === 'POST /rest/v1/rpc/claim_multiplayer_room_seat'

    it('admits D for a new private Sudamericana room of a D reader, Classic and Stars, after reading the D object', () => {
      for (const stars of [false, true]) {
        const step = createWith({ storage: { ...dStorage, ...cStorage }, request: sudamericana(stars ? { stars: true } : {}) })
        expect(roomInserts(step)[0]?.body, `stars=${stars}`).toMatchObject({ competition: 'sudamericana', league: 'sudamericana', mode: 'sudamericana', visibility: 'private', engine_version: 8, capacity: 32 })
        expect(settingsOf(step).catalogAdmission, `stars=${stars}`).toBe(D)
        expect(settingsOf(step).stars, `stars=${stars}`).toBe(stars ? true : undefined)
        // The lobby carries the admission only: the pin and the hash are written by the start.
        expect(settingsOf(step).catalogRevision, `stars=${stars}`).toBeUndefined()
        expect(roomInserts(step)[0].body?.replay_pool_hash ?? null, `stars=${stars}`).toBeNull()
        expect(storageCalls(step), `stars=${stars}`).toEqual([dDownload])
        expect(step.calls.slice(0, step.calls.indexOf(dDownload)).filter(roomOrSeatWrite), `stars=${stars}`).toEqual([])
        expect(fallbackWarns(step), `stars=${stars}`).toEqual([])
      }
    })

    it('creates the room on A when the D object is not in Storage: the read comes before any room or seat write', () => {
      // Storage holds the object of C and nothing at the key of D (the Edge published before the upload).
      for (const stars of [false, true]) {
        const step = createWith({ storage: cStorage, request: sudamericana(stars ? { stars: true } : {}) })
        expect(storageCalls(step), `stars=${stars}`).toEqual([dDownload])
        expect(step.calls.slice(0, step.calls.indexOf(dDownload)).filter(roomOrSeatWrite), `stars=${stars}`).toEqual([])
        // One room, with no admission (A) and no pin or hash of any catalog.
        const [insert] = roomInserts(step)
        expect(settingsOf(step).catalogAdmission, `stars=${stars}`).toBeUndefined()
        expect(settingsOf(step).catalogRevision, `stars=${stars}`).toBeUndefined()
        expect(insert.body?.replay_pool_hash ?? null, `stars=${stars}`).toBeNull()
        const [warn] = fallbackWarns(step)
        expect(JSON.parse(warn.slice(warn.indexOf('{'))), `stars=${stars}`).toEqual({ competition: 'sudamericana', unavailable: D, path: dRef.path, admitted: LEGACY_CATALOG_REVISION })
      }
    })

    it('keeps on A a new Sudamericana room that is public or whose host does not read D, without asking Storage', () => {
      const everyObject = { ...dStorage, ...cStorage }
      for (const [name, step] of [
        ['public room', createWith({ storage: everyObject, request: sudamericana({ visibility: 'public' }) })],
        ['public Stars room', createWith({ storage: everyObject, request: sudamericana({ visibility: 'public', stars: true }) })],
        // The build published before D (#359), the release of B and a client A: their own room is a room of A.
        ['build before D (B, C)', createWith({ storage: everyObject, request: sudamericana(readsBC) })],
        ['reader of B only', createWith({ storage: everyObject, request: sudamericana({ catalogRevisionCapabilities: undefined }) })],
        ['client A', createWith({ storage: everyObject, request: sudamericana({ catalogRevisionCapability: undefined, catalogRevisionCapabilities: undefined }) })],
        ['D without protocol 1', createWith({ storage: everyObject, request: sudamericana({ catalogRevisionProtocol: undefined }) })],
      ] as const) {
        expect(storageCalls(step), name).toEqual([])
        expect(settingsOf(step).catalogAdmission, name).toBeUndefined()
        expect(fallbackWarns(step), name).toEqual([])
      }
    })

    // The two rows side by side: the Bundesliga of the same host is still a room of E, read from the
    // object of E alone, and the room of the Libertadores (the pool the Sudamericana shares squads
    // with) is a room of A.
    it('leaves the Bundesliga on E and the Libertadores on A for the same host', () => {
      const everyObject = { ...dStorage, ...eStorage }
      for (const stars of [false, true]) {
        const germany = createWith({ storage: everyObject, request: create({ competition: 'bundesliga', ...readsE, ...(stars ? { stars: true } : {}) }) })
        expect(settingsOf(germany).catalogAdmission, `stars=${stars}`).toBe(E)
        expect(storageCalls(germany), `stars=${stars}`).toEqual([eDownload])
        const libertadores = createWith({ storage: everyObject, request: create({ competition: 'libertadores', capacity: 32, ...readsE, ...(stars ? { stars: true } : {}) }) })
        expect(settingsOf(libertadores).catalogAdmission, `stars=${stars}`).toBeUndefined()
        expect(storageCalls(libertadores), `stars=${stars}`).toEqual([])
      }
    })

    // The lobby the function of this tree creates, then a client that does not read D at its door.
    it('refuses a client without the D reader in the lobby it created, with app-update-required and no seat', () => {
      const [insert] = roomInserts(createWith({ storage: dStorage, request: sudamericana() }))
      expect((insert.body?.settings as Row).catalogAdmission).toBe(D)
      const now = new Date().toISOString()
      const hostSeatId = '66666666-6666-4666-8666-666666666666'
      const host = { id: hostSeatId, room_id: roomId, auth_user_id: otherUserId, is_cpu: false, draft_status: 'pending', slot_number: 1, last_seen_at: now, joined_at: now }
      const mine = { id: seatId, room_id: roomId, auth_user_id: userId, is_cpu: false, draft_status: 'pending', slot_number: 2, last_seen_at: now, joined_at: now }
      const lobbyD = {
        ...insert.body, id: roomId, code: roomCode, status: 'lobby', host_player_id: hostSeatId, creator_auth_user_id: otherUserId,
        current_round: 0, live_state: null, replay_pool_hash: null, started_at: null, created_at: now, updated_at: now, players: [host],
      }
      const joinAs = (identity: object) => run({
        user,
        tables: { multiplayer_rooms: [lobbyD] },
        rpc: {
          claim_multiplayer_room_seat: { body: mine },
          reconcile_multiplayer_room_presence: { body: { ...lobbyD, players: undefined } },
          mp_room_live_rooms: { body: [{ hosts_directory_room: false, directory_joined: 0, legacy_joined: 0 }] },
        },
        storage: dStorage,
        requests: [{ auth: true, body: { action: 'join_room', code: roomCode, clientBuildId: CLIENT_BUILD_ID, clientPlatform: 'web', ...identity } }],
      })[0]
      const claims = (step: StepResult) => step.rpcCalls.filter((call) => call.name === 'claim_multiplayer_room_seat')
      for (const [name, identity] of [
        ['build before D (B, C)', readsBC],
        ['reader of B only (81a56dbc)', capable],
        ['client A', { catalogRevisionProtocol: 1, engineFingerprint: ENGINE_FINGERPRINT }],
        ['client before the pins', {}],
      ] as const) {
        const step = joinAs(identity)
        expect(step.body, name).toMatchObject({ ok: false, error: 'app-update-required' })
        expect(claims(step), name).toEqual([])
        expect(step.writes, name).toEqual([])
        expect(storageCalls(step), name).toEqual([])
      }
      const seated = joinAs(readsBCD)
      expect(seated.body, JSON.stringify(seated.body)).toMatchObject({ ok: true, session: { roomCode, playerId: seatId } })
      expect(claims(seated)).toHaveLength(1)
    })
  })
})

// The load test lost one player per room with `invalid-confirm-xi:illegal-pick`. The app completes
// an unfinished draft when its timer reaches zero and confirms it, so that confirm reaches the
// server just after the deadline. Once the deadline sweep (finalize_expired_multiplayer_draft,
// 0057) has made the seat `left` and moved it to capacity + slot, the deck replayed for the new
// slot is not the one the player drew. The seat is out of the room either way: the answer must be
// `draft-abandoned`, which the app knows, before any trace check or write.
//
// The sweep waits a grace past the deadline (_shared/multiplayerDraftDeadline.ts): the automatic
// confirmation of a player who is in the room is sent at or after the deadline by construction,
// and it must find the seat. Only a confirm that arrives after deadline + grace is refused.
//
// The router measures the age of the draft with its own clock: every run of this block passes
// `now` and derives every stamp from it.
describe.skipIf(!denoAvailable)('confirm_draft after the draft deadline (Deno)', () => {
  const capacity = 20
  const roomSeed = 123456
  const otherSeatId = '66666666-6666-4666-8666-666666666666'
  const otherSeatToken = 'other-seat-token-9d1b7c2a'
  const DRAFT_MS = MULTIPLAYER_TIMING.draftTimeoutMs
  const GRACE_MS = MULTIPLAYER_DRAFT_CONFIRM_GRACE_MS
  let dir = ''
  let poolFile = ''
  let ops: MultiplayerDraftTraceOp[] = []
  let xi: { pos: string; name: string; overall: number }[] = []

  beforeAll(async () => {
    await loadPool('brasileirao', false, ENGINE_VERSION)
    const pool = getPool('brasileirao', false, ENGINE_VERSION)
    dir = mkdtempSync(join(tmpdir(), 'mp-confirm-deadline-'))
    poolFile = writeBrasileiraoReplayPool(dir)
    // The player's own draft on slot 1, as the app draws it.
    const formation = FORMATIONS.find((item) => item.id === '4-3-3')!
    const budget = rerollBudget(false, false)
    let draft = startDraft(pool, formation, mulberry32(deriveMultiplayerDraftSeed(roomSeed, 1)), budget.total, false, potPicksFor('roundRobin'), budget.adGated)
    ops = []
    while (!isDraftDone(draft)) {
      const option = draft.current.players
        .map((candidate, index) => ({ candidate, index, slots: eligibleSlotsFor(candidate, draft) }))
        .find((entry) => entry.slots.length > 0)
      if (!option) throw new Error('test draft has no eligible player')
      ops.push(['p', option.index, option.slots[0]])
      draft = pickPlayer(draft, option.candidate, option.slots[0])
    }
    xi = draft.picks.map((pick, index) => ({ pos: formation.slots[index].pos, name: pick!.name, overall: pick!.overall }))
  })

  afterAll(() => {
    if (dir) rmSync(dir, { recursive: true, force: true })
  })

  const stamp = (ms: number) => new Date(ms).toISOString()
  // The room `sinceDeadlineMs` after its draft deadline at the moment `now`: the viewer's seat with
  // four signings and no confirmation, the host's seat confirmed and seen a moment ago.
  const draftingRoom = (now: number, sinceDeadlineMs: number, seat: Row = {}) => {
    const startedAt = stamp(now - DRAFT_MS - sinceDeadlineMs)
    const seen = stamp(now - 5_000)
    return {
      id: roomId,
      code: roomCode,
      visibility: 'public',
      status: 'drafting',
      engine_version: ENGINE_VERSION,
      competition: 'brasileirao',
      league: 'brasileirao',
      mode: 'roundRobin',
      capacity,
      seed: roomSeed,
      host_player_id: otherSeatId,
      current_round: 0,
      live_state: null,
      settings: {},
      created_at: startedAt,
      updated_at: startedAt,
      started_at: startedAt,
      players: [
        { id: seatId, room_id: roomId, auth_user_id: userId, is_cpu: false, is_member: false, guest_token: seatToken, formation_id: '4-3-3', draft_status: 'drafting', slot_number: 1, picks_count: 4, draft_ops: ops.slice(0, 4), last_seen_at: seen, joined_at: startedAt, ...seat },
        { id: otherSeatId, room_id: roomId, auth_user_id: otherUserId, is_cpu: false, is_member: false, guest_token: otherSeatToken, formation_id: '4-3-3', draft_status: 'confirmed', slot_number: 2, last_seen_at: seen, joined_at: startedAt },
      ],
    }
  }
  const progress = () => ({
    body: { action: 'draft_progress', code: roomCode, playerId: seatId, playerToken: seatToken, picksCount: 11, draftOps: ops, clientBuildId: CLIENT_BUILD_ID },
    auth: true,
  })
  const confirm = () => ({
    body: { action: 'confirm_draft', code: roomCode, playerId: seatId, playerToken: seatToken, draftOps: ops, xi, average: 80, clientBuildId: CLIENT_BUILD_ID },
    auth: true,
  })
  // The poll of the other seat's app, and the heartbeat of the seat's own app. A heartbeat settles
  // the room only when the presence RPC says so (`settle_due`): here it does.
  const otherPoll = () => ({ body: { action: 'get_room', code: roomCode, playerId: otherSeatId, playerToken: otherSeatToken, clientBuildId: CLIENT_BUILD_ID } })
  const beat = () => ({ body: { action: 'heartbeat', code: roomCode, playerId: seatId, playerToken: seatToken, clientBuildId: CLIENT_BUILD_ID }, auth: true })
  const storage = () => ({ [`replay-pools/${legacyBrasileiraoPath}`]: poolFile })
  type Request = Scenario['requests'][number]
  // One room and the requests that reach it, each `sinceDeadlineMs` after the draft deadline. The
  // fake holds what each RPC writes: the sweep makes the seat `left` at capacity + slot, the commit
  // makes it `confirmed` where it is.
  const runAround = (requests: { sinceDeadlineMs: number; request: Request; user?: Row }[], seat: Row = {}) => {
    const deadline = Date.now()
    const room = draftingRoom(deadline, 0, seat)
    const roomRow = { ...room, players: undefined }
    const swept = room.players.map((player) => player.id === seatId ? { ...player, draft_status: 'left', slot_number: capacity + 1 } : { ...player })
    const confirmed = room.players.map((player) => player.id === seatId ? { ...player, draft_status: 'confirmed', picks_count: 11, xi } : { ...player })
    return run({
      now: stamp(deadline + requests[0].sinceDeadlineMs),
      user,
      tables: { multiplayer_rooms: [room], multiplayer_players: room.players.map((player) => ({ ...player })) },
      rpc: {
        reconcile_multiplayer_room_presence: { body: roomRow },
        finalize_expired_multiplayer_draft: { body: roomRow },
        record_multiplayer_draft_progress: { body: { updated: true, status: 'drafting', draft_status: 'drafting', picks_count: 11 } },
        multiplayer_presence_beat: { body: { ok: true, settle_due: true } },
      },
      afterRpc: {
        finalize_expired_multiplayer_draft: { multiplayer_players: swept, multiplayer_rooms: [{ ...room, players: swept.map((player) => ({ ...player })) }] },
        commit_multiplayer_draft_confirmation: { multiplayer_players: confirmed, multiplayer_rooms: [{ ...room, players: confirmed.map((player) => ({ ...player })) }] },
      },
      storage: storage(),
      requests: requests.map(({ sinceDeadlineMs, request }) => ({ ...request, now: stamp(deadline + sinceDeadlineMs) })),
    })
  }
  const rpcNames = (step: StepResult) => step.rpcCalls.map((call) => call.name)
  const seatIn = (step: StepResult) => {
    const players = ((step.body.snapshot as Row | undefined)?.players ?? []) as Row[]
    const seat = players.find((player) => player.id === seatId)
    return seat ? { draft_status: seat.draft_status, slot_number: seat.slot_number, is_cpu: seat.is_cpu === true } : null
  }

  it('answers draft-abandoned when the sweep already moved the seat to capacity + slot', () => {
    const [step] = runAround([{ sinceDeadlineMs: -120_000, request: confirm() }], { draft_status: 'left', slot_number: capacity + 1 })
    expect(step.body).toMatchObject({ ok: false, error: 'draft-abandoned' })
    expect(rpcNames(step)).not.toContain('commit_multiplayer_draft_confirmation')
  })

  it('accepts a confirm that arrives just before the deadline', () => {
    const [step] = runAround([{ sinceDeadlineMs: -1, request: confirm() }])
    expect(step.body).toMatchObject({ ok: true })
    expect(rpcNames(step)).toEqual(['commit_multiplayer_draft_confirmation'])
  })

  // The app's own confirmation at zero: requested 0.2 s to 1.1 s after the deadline in a tab in the
  // foreground (measured on the real screen), later on a slow network.
  it.each([
    ['at the deadline', 0],
    ['1 s after the deadline', 1_000],
    ['1 ms before the end of the grace', GRACE_MS - 1],
  ])('keeps the seat of a confirm that arrives %s', (_name, sinceDeadlineMs) => {
    const [step] = runAround([{ sinceDeadlineMs, request: confirm() }])
    expect(step.body).toMatchObject({ ok: true })
    expect(rpcNames(step)).toContain('commit_multiplayer_draft_confirmation')
    expect(rpcNames(step)).not.toContain('finalize_expired_multiplayer_draft')
    const commit = step.rpcCalls.find((call) => call.name === 'commit_multiplayer_draft_confirmation')!.args!
    expect(commit).toMatchObject({ p_room_id: roomId, p_player_id: seatId, p_user_id: userId })
    // The XI the player drew and the app completed, replayed on the deck of slot 1.
    expect(commit.p_xi).toEqual(xi)
    // The seat is still the player's: confirmed in its own slot, no CPU in it.
    expect(seatIn(step)).toEqual({ draft_status: 'confirmed', slot_number: 1, is_cpu: false })
  })

  it('answers draft-abandoned when the confirm itself runs the sweep (it arrives when the grace is over)', () => {
    for (const sinceDeadlineMs of [GRACE_MS, GRACE_MS + 60_000]) {
      const [step] = runAround([{ sinceDeadlineMs, request: confirm() }])
      expect(rpcNames(step), String(sinceDeadlineMs)).toContain('finalize_expired_multiplayer_draft')
      expect(step.body, String(sinceDeadlineMs)).toMatchObject({ ok: false, error: 'draft-abandoned' })
      expect(rpcNames(step), String(sinceDeadlineMs)).not.toContain('commit_multiplayer_draft_confirmation')
    }
  })

  // Every other app in the room polls right after the deadline. That request must not take the
  // seat while its own app is sending the trace and the confirmation.
  it('does not sweep on a heartbeat or on another seat\'s poll inside the grace, and sweeps on the first poll after it', () => {
    const [heartbeat, early, late] = runAround([
      { sinceDeadlineMs: 1_000, request: beat() },
      { sinceDeadlineMs: GRACE_MS - 1, request: otherPoll() },
      { sinceDeadlineMs: GRACE_MS, request: otherPoll() },
    ])
    expect(heartbeat.body).toMatchObject({ ok: true })
    expect(rpcNames(heartbeat)).toContain('reconcile_multiplayer_room_presence')
    expect(rpcNames(heartbeat)).not.toContain('finalize_expired_multiplayer_draft')
    expect(early.body).toMatchObject({ ok: true })
    expect(rpcNames(early)).not.toContain('finalize_expired_multiplayer_draft')
    expect(seatIn(early)).toEqual({ draft_status: 'drafting', slot_number: 1, is_cpu: false })
    expect(late.body).toMatchObject({ ok: true })
    expect(rpcNames(late)).toContain('finalize_expired_multiplayer_draft')
    // The row past the capacity is the player who left; the snapshot lists it as such.
    expect(seatIn(late)).toEqual({ draft_status: 'left', slot_number: capacity + 1, is_cpu: false })
  })

  it('keeps the seat through the whole exchange of a present app: the others poll, then its trace and its confirm arrive', () => {
    const [poll, trace, done] = runAround([
      { sinceDeadlineMs: 1_000, request: otherPoll() },
      { sinceDeadlineMs: 1_200, request: progress() },
      { sinceDeadlineMs: 1_400, request: confirm() },
    ])
    expect(rpcNames(poll)).not.toContain('finalize_expired_multiplayer_draft')
    expect(trace.body).toMatchObject({ ok: true })
    expect(rpcNames(trace)).toContain('record_multiplayer_draft_progress')
    expect(done.body).toMatchObject({ ok: true })
    expect(rpcNames(done)).toContain('commit_multiplayer_draft_confirmation')
    expect(seatIn(done)).toEqual({ draft_status: 'confirmed', slot_number: 1, is_cpu: false })
  })

  // A live draft room (Weekend League) gets no grace: the server builds every XI there, so no
  // confirmation is on its way. Its draft is settled by the first request at its own hard stop.
  // The scenario serves no live draft row and no Weekend pool: what it shows is the moment the
  // settle starts (the force finish of the live draft reads its row), not how it ends.
  it('settles a live draft room at its own deadline, with no grace', () => {
    const pollAt = (sinceDeadlineMs: number) => {
      const now = Date.now()
      const startedAt = stamp(now - LIVE_DRAFT_TIMING.draftTimeoutMs - sinceDeadlineMs)
      const base = draftingRoom(now, 0)
      const room = {
        ...base, competition: 'weekend', host_player_id: null, settings: { liveDraft: LIVE_DRAFT_VERSION },
        created_at: startedAt, updated_at: startedAt, started_at: startedAt,
        players: base.players.map((player) => ({ ...player, draft_status: 'drafting', joined_at: startedAt })),
      }
      const roomRow = { ...room, players: undefined }
      const [step] = run({
        now: stamp(now),
        user,
        tables: { multiplayer_rooms: [room], multiplayer_players: room.players.map((player) => ({ ...player })) },
        rpc: { reconcile_multiplayer_room_presence: { body: roomRow }, finalize_expired_multiplayer_draft: { body: roomRow } },
        requests: [otherPoll()],
      })
      return step
    }
    const forceFinish = 'GET /rest/v1/multiplayer_live_drafts'
    const before = pollAt(-1)
    expect(before.body).toMatchObject({ ok: true })
    expect(rpcNames(before)).not.toContain('reconcile_multiplayer_room_presence')
    expect(before.calls).not.toContain(forceFinish)
    const due = pollAt(0)
    expect(rpcNames(due)).toContain('reconcile_multiplayer_room_presence')
    expect(due.calls).toContain(forceFinish)
    expect(due.errors.some((line) => line.includes('live draft force finish failed'))).toBe(true)
  })

  it('refuses the confirm of a seat another request swept after the grace', () => {
    const [poll, done] = runAround([
      { sinceDeadlineMs: GRACE_MS, request: otherPoll() },
      { sinceDeadlineMs: GRACE_MS + 400, request: confirm() },
    ])
    expect(rpcNames(poll)).toContain('finalize_expired_multiplayer_draft')
    expect(done.body).toMatchObject({ ok: false, error: 'draft-abandoned' })
    expect(rpcNames(done)).not.toContain('commit_multiplayer_draft_confirmation')
  })
})

// "Jogar agora" (single queue): the server seats every entrant in the open quick lobby with the most
// people that has a seat for it, or opens the next one with the competition of the rotation. The
// last seats of a lobby wait for a Patrono. The request picks nothing. The queue opens with engine
// v8 (the start of season 7), and every answer says when.
const quickKey = 'quick:2026-11-19T12:00:00.000Z'
const quickNow = () => new Date().toISOString()
const minutesAgo = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString()
const quickUser = (index: number) => `aaaaaaaa-0000-4000-8000-${String(index).padStart(12, '0')}`
function quickLobby(id: string, code: string, humans: number, extra: Row = {}): Row {
  const now = quickNow()
  return {
    id, code, status: 'lobby', visibility: 'public', engine_version: ENGINE_VERSION,
    competition: 'brasileirao', league: 'brasileirao', mode: 'roundRobin', capacity: 20,
    created_at: now, updated_at: now,
    settings: { quickPlay: { key: quickKey, version: 1, competition: 'brasileirao' }, roundSpeed: 'fast', ...(humans >= 2 ? { lobbyReadyAt: now } : {}) },
    players: Array.from({ length: humans }, (_, index) => ({
      id: `${id}-seat-${index + 1}`, room_id: id, auth_user_id: quickUser(index + 1), is_cpu: false,
      draft_status: 'joined', slot_number: index + 1, last_seen_at: now, joined_at: now, display_name: `Jogador ${index + 1}`,
    })),
    ...extra,
  }
}
// A quick room its players walked away from: nobody was seen for `idleMinutes`, and nothing closed it
// yet (the cleanup closes a room after 6 h idle). `status` is 'lobby' for a lobby left behind by a
// closed tab, or 'live' for a room abandoned in play.
function abandonedQuickRoom(index: number, status: 'lobby' | 'live', idleMinutes = 30): Row {
  const id = `stale-${status}-${index}`
  const seen = minutesAgo(idleMinutes)
  const room = quickLobby(id, `${status === 'lobby' ? 'SL' : 'SP'}${String(index).padStart(4, '0')}`, 3, {
    status,
    // Older than any lobby of the tests, one minute apart.
    created_at: minutesAgo(300 - index),
    updated_at: seen,
  })
  for (const player of room.players as Row[]) {
    player.last_seen_at = seen
    // Other accounts than the ones of the open lobbies.
    player.auth_user_id = quickUser(1000 + index * 10 + Number(player.slot_number))
  }
  return room
}
const profile = (extra: Row = {}) => ({ id: userId, display_name: 'Craque', paid: false, paid_until: null, patron_until: null, ...extra })
const patronProfile = () => profile({ paid: true, paid_until: new Date(Date.now() + 30 * 86_400_000).toISOString(), patron_until: new Date(Date.now() + 30 * 86_400_000).toISOString() })
const enterQuick = (extra: Row = {}) => ({ body: { action: 'enter_quick', clientBuildId: CLIENT_BUILD_ID, playerToken: 'quick-token-1', ...extra }, auth: true })
// The queue is open: engine v8 has started.
const queueOpen = { engine_version_starts_at: { body: STARTED } }
// `slot`: the seat the claim gives, the lowest free one of the lobby (the lobbies of the tests are
// filled from seat 1). A seat past the limit of the entrant's tier goes back (returnHeldQuickPlaySeat).
const seatRpc = (roomIdValue: string, slot = 4) => ({
  ...queueOpen,
  claim_multiplayer_room_seat: { body: { id: 'new-seat', room_id: roomIdValue, auth_user_id: userId, is_cpu: false, draft_status: 'joined', slot_number: slot, last_seen_at: quickNow() } },
  reconcile_multiplayer_room_presence: { body: { id: roomIdValue, status: 'lobby', settings: {} } },
})
// The tables of a scenario: the rooms with their seats embedded, and the same seats as the rows of
// multiplayer_players (the queue finds an account's own room from its seats).
const queueTables = (rooms: Row[], account: Row = profile()) => ({
  profiles: [account],
  multiplayer_rooms: rooms,
  multiplayer_players: rooms.flatMap((room) => (room.players as Row[]).map((player) => ({ ...player }))),
})
const claimedRoom = (step: StepResult) => step.rpcCalls.filter((call) => call.name === 'claim_multiplayer_room_seat').map((call) => call.args?.p_room_id)
const insertedRooms = (step: StepResult) => step.writes.filter((write) => write.method === 'POST' && write.table === 'multiplayer_rooms').map((write) => write.body as Row)

describe.skipIf(!denoAvailable)('"Jogar agora" single queue (Deno)', () => {
  it('opens the next lobby with the competition of the rotation; the request picks nothing', () => {
    const forged = {
      competition: 'champions', capacity: 36, visibility: 'private', stars: true, encyclopedia: true, playStyle: 'offensive',
      speed: 'normal', dailyChallenge: true, quickPlay: { key: 'quick:forged', competition: 'champions' }, weekendEventId: undefined,
    }
    const before = quickPlaySlot()
    const [step] = run({ user, filterTables: true, rpc: queueOpen, tables: { profiles: [profile()] }, requests: [enterQuick(forged)] })
    const after = quickPlaySlot()
    const inserted = insertedRooms(step)
    // The fake database answers no insert, so the function tries 5 codes and gives up: every try
    // asked for the same room.
    expect(inserted.length).toBeGreaterThan(0)
    for (const room of inserted) {
      const slot = room.competition === before.competition ? before : after
      expect(room).toMatchObject({ competition: slot.competition, capacity: QUICK_PLAY_CAPACITY[slot.competition], visibility: 'public', engine_version: ENGINE_VERSION })
      expect(room.settings).toEqual({ quickPlay: { key: slot.key, version: 2, competition: quickPlayMarkCompetition(slot.competition) }, roundSpeed: 'fast' })
    }
  })

  it('never opens a quick lobby from create_room', () => {
    const [step] = run({
      user, filterTables: true, rpc: queueOpen, tables: { profiles: [profile()] },
      requests: [{ body: { action: 'create_room', clientBuildId: CLIENT_BUILD_ID, competition: 'brasileirao', capacity: 20, visibility: 'public', quickPlay: { key: quickKey, version: 1, competition: 'brasileirao' } }, auth: true }],
    })
    const inserted = insertedRooms(step)
    expect(inserted.length).toBeGreaterThan(0)
    for (const room of inserted) expect(room.settings).not.toHaveProperty('quickPlay')
  })

  it('seats the entrant in the open quick lobby with the most people, and records the entry', () => {
    const older = quickLobby('quick-room-a', 'QUICKA', 1, { created_at: minutesAgo(10) })
    const fuller = quickLobby('quick-room-b', 'QUICKB', 3, { created_at: minutesAgo(5) })
    // A custom lobby, older and fuller than both, is not part of the queue.
    const custom = { ...quickLobby('custom-room', 'CUSTOM', 6, { created_at: minutesAgo(60) }), settings: {} }
    const [step] = run({
      user, filterTables: true, rpc: seatRpc('quick-room-b'),
      tables: queueTables([older, custom, fuller]),
      requests: [enterQuick({ competition: 'english' })],
    })
    expect(step.body).toMatchObject({ ok: true, session: { roomCode: 'QUICKB', playerId: 'new-seat' } })
    expect(claimedRoom(step)).toEqual(['quick-room-b'])
    expect(insertedRooms(step)).toEqual([])
    const entries = step.writes.filter((write) => write.table === 'multiplayer_quick_play_entries')
    expect(entries.map((write) => write.body)).toEqual([{ room_id: 'quick-room-b', user_id: userId, competition: 'brasileirao', is_patron: false, opened_room: false }])
  })

  it('takes the older of two open lobbies with the same number of people', () => {
    const older = quickLobby('quick-room-a', 'QUICKA', 2, { created_at: minutesAgo(10) })
    const newer = quickLobby('quick-room-b', 'QUICKB', 2, { created_at: minutesAgo(5) })
    const [step] = run({ user, filterTables: true, rpc: seatRpc('quick-room-a'), tables: queueTables([newer, older]), requests: [enterQuick()] })
    expect(claimedRoom(step)).toEqual(['quick-room-a'])
  })

  it('goes back to the quick lobby where the entrant already sits', () => {
    const fuller = quickLobby('quick-room-a', 'QUICKA', 5, { created_at: minutesAgo(10) })
    const own = quickLobby('quick-room-b', 'QUICKB', 2, { created_at: minutesAgo(5) })
    ;(own.players as Row[])[1].auth_user_id = userId
    const [step] = run({
      user, filterTables: true, rpc: seatRpc('quick-room-b'),
      tables: queueTables([fuller, own]),
      requests: [enterQuick()],
    })
    expect(step.body).toMatchObject({ ok: true, session: { roomCode: 'QUICKB' } })
    expect(claimedRoom(step)).toEqual(['quick-room-b'])
    expect(insertedRooms(step)).toEqual([])
  })

  // The cleanup closes a room only after 6 h idle, so on a busy day dozens of quick rooms nobody is
  // in any more are still unfinished: rooms abandoned in play, and lobbies left by a closed tab. They
  // are older than the lobby with people in it, and none of them may hide it.
  describe('with more than 40 abandoned quick rooms', () => {
    const abandoned = () => [
      ...Array.from({ length: 45 }, (_, index) => abandonedQuickRoom(index, 'live')),
      ...Array.from({ length: 45 }, (_, index) => abandonedQuickRoom(index, 'lobby')),
    ]

    // These scenarios are about 190 KB of JSON, and one argument of a command may have 128 KB on
    // Linux (all of them 1 MB on macOS): the scenario reaches the harness through stdin. This one is
    // larger than either limit.
    it('reaches the harness whatever the size of the scenario', () => {
      const steps = run({ requests: [{ body: { action: 'list_public' } }], padding: 'x'.repeat(1_200_000) } as Scenario)
      expect(steps).toHaveLength(1)
      expect(typeof steps[0].status).toBe('number')
    })

    it('seats a new entrant in the lobby with people in it, and opens no other', () => {
      const open = quickLobby('quick-open', 'QOPEN1', 3)
      const [step] = run({ user, filterTables: true, rpc: seatRpc('quick-open'), tables: queueTables([...abandoned(), open]), requests: [enterQuick()] })
      expect(step.body).toMatchObject({ ok: true, session: { roomCode: 'QOPEN1' } })
      expect(claimedRoom(step)).toEqual(['quick-open'])
      expect(insertedRooms(step)).toEqual([])
    })

    it('gives the account that already sits in that lobby its own seat back, never a second one', () => {
      const open = quickLobby('quick-open', 'QOPEN1', 3)
      ;(open.players as Row[])[2].auth_user_id = userId
      const [step] = run({ user, filterTables: true, rpc: seatRpc('quick-open'), tables: queueTables([...abandoned(), open]), requests: [enterQuick()] })
      expect(step.body).toMatchObject({ ok: true, session: { roomCode: 'QOPEN1' } })
      expect(claimedRoom(step)).toEqual(['quick-open'])
      expect(insertedRooms(step)).toEqual([])
    })

    it('finds the seat of an account in a quick room in play, however many rooms are older', () => {
      // The room started 2 minutes ago and its players are there: the newest of 91 unfinished rooms.
      const playing = quickLobby('quick-playing', 'QPLAY1', 4, { status: 'live', created_at: minutesAgo(8) })
      ;(playing.players as Row[])[0].auth_user_id = userId
      const open = quickLobby('quick-open', 'QOPEN1', 3)
      const [step] = run({
        user, filterTables: true,
        // The presence reconciliation of the join keeps the room as it is: in play.
        rpc: { ...seatRpc('quick-playing'), reconcile_multiplayer_room_presence: { body: { ...playing, players: undefined } } },
        tables: queueTables([...abandoned(), playing, open]),
        updates: { multiplayer_players: { ...(playing.players as Row[])[0] } },
        requests: [enterQuick()],
      })
      expect(step.body).toMatchObject({ ok: true, session: { roomCode: 'QPLAY1', playerId: 'quick-playing-seat-1' } })
      expect(claimedRoom(step)).toEqual([])
      expect(insertedRooms(step)).toEqual([])
    })

    it('shows that lobby on list_public', () => {
      const open = quickLobby('quick-open', 'QOPEN1', 3)
      const [step] = run({
        filterTables: true,
        rpc: { ...queueOpen, list_public_multiplayer_rooms: { body: { rooms: [], activeRooms: [] } } },
        tables: queueTables([...abandoned(), open]),
        requests: [{ body: { action: 'list_public' } }],
      })
      expect(step.body.quickPlay).toMatchObject({ code: 'QOPEN1', humans: 3, competition: 'brasileirao', capacity: 20 })
    })

    it('never tries more than 3 lobbies nobody is in before it opens the next one', () => {
      // No lobby has people. The fake refuses every seat, as a lobby that just closed does.
      const [step] = run({
        user, filterTables: true,
        rpc: { ...queueOpen, claim_multiplayer_room_seat: { status: 400, body: { message: 'room-full' } }, reconcile_multiplayer_room_presence: { body: { id: 'stale-lobby-44', status: 'lobby', settings: {} } } },
        tables: queueTables(abandoned()),
        requests: [enterQuick()],
      })
      // 3 of the 45 (which ones: quickPlayLobbyOrder, tests/multiplayer-quick-play.test.ts). The fake
      // reconciliation answers one room for every lobby, so the ids here say nothing.
      expect(claimedRoom(step)).toHaveLength(3)
      expect(insertedRooms(step).length).toBeGreaterThan(0)
    })
  })

  it('never seats an entrant in a lobby nobody is in while another has people', () => {
    // The lobby left behind has more seats taken, and is older: the old order went there first.
    const left = abandonedQuickRoom(1, 'lobby')
    const open = quickLobby('quick-open', 'QOPEN1', 1)
    const [step] = run({ user, filterTables: true, rpc: seatRpc('quick-open'), tables: queueTables([left, open]), requests: [enterQuick()] })
    expect(claimedRoom(step)).toEqual(['quick-open'])
    // And the button shows the lobby with people, with the one who is there.
    const [listing] = run({
      filterTables: true,
      rpc: { ...queueOpen, list_public_multiplayer_rooms: { body: { rooms: [], activeRooms: [] } } },
      tables: queueTables([left, open]),
      requests: [{ body: { action: 'list_public' } }],
    })
    expect(listing.body.quickPlay).toMatchObject({ code: 'QOPEN1', humans: 1 })
  })

  it('goes on to the queue when the room the account sat in closes at that very read', () => {
    // The account left a quick room in play an hour ago and nobody else stayed. The room is still
    // "live" in the table; the join's presence reconciliation closes it. The seat is still the
    // account's, but a closed room is nowhere to go back to.
    const gone = quickLobby('quick-gone', 'QGONE1', 2, { status: 'live', created_at: minutesAgo(90), updated_at: minutesAgo(60) })
    for (const player of gone.players as Row[]) player.last_seen_at = minutesAgo(60)
    ;(gone.players as Row[])[0].auth_user_id = userId
    const open = quickLobby('quick-open', 'QOPEN1', 2)
    const closed = { ...gone, status: 'finished', host_player_id: null }
    const [step] = run({
      user, filterTables: true,
      rpc: { ...seatRpc('quick-open'), reconcile_multiplayer_room_presence: { body: { ...closed, players: undefined } } },
      afterRpc: { reconcile_multiplayer_room_presence: { multiplayer_rooms: [closed, open] } },
      tables: queueTables([gone, open]),
      updates: { multiplayer_players: { ...(gone.players as Row[])[0] } },
      requests: [enterQuick()],
    })
    expect(step.rpcCalls.map((call) => call.name)).toContain('reconcile_multiplayer_room_presence')
    expect(step.body).toMatchObject({ ok: true, session: { roomCode: 'QOPEN1', playerId: 'new-seat' } })
    expect(claimedRoom(step)).toEqual(['quick-open'])
  })

  it(`holds the last ${QUICK_PLAY_PATRON_SEATS} seats of a lobby for a Patrono`, () => {
    const almostFull = quickLobby('quick-room-a', 'QUICKA', 20 - QUICK_PLAY_PATRON_SEATS)
    const free = run({
      user, filterTables: true, rpc: seatRpc('quick-room-a'),
      tables: queueTables([almostFull]),
      requests: [enterQuick(), { body: { action: 'join_room', code: 'QUICKA', clientBuildId: CLIENT_BUILD_ID }, auth: true }],
    })
    // Without Patrono the entrant opens the next lobby, and a join by code finds the room full.
    expect(claimedRoom(free[0])).toEqual([])
    expect(insertedRooms(free[0]).length).toBeGreaterThan(0)
    expect(free[1].body).toMatchObject({ ok: false, error: 'room-full' })
    expect(claimedRoom(free[1])).toEqual([])

    const [patron] = run({
      user, filterTables: true, rpc: seatRpc('quick-room-a', 20 - QUICK_PLAY_PATRON_SEATS + 1),
      tables: queueTables([almostFull], patronProfile()),
      requests: [enterQuick()],
    })
    expect(patron.body).toMatchObject({ ok: true, session: { roomCode: 'QUICKA' } })
    expect(claimedRoom(patron)).toEqual(['quick-room-a'])
    expect(insertedRooms(patron)).toEqual([])
    expect(patron.writes.find((write) => write.table === 'multiplayer_quick_play_entries')?.body).toMatchObject({ is_patron: true })

    // One seat before the held ones, anyone still enters.
    const [open] = run({
      user, filterTables: true, rpc: seatRpc('quick-room-a', 20 - QUICK_PLAY_PATRON_SEATS),
      tables: queueTables([quickLobby('quick-room-a', 'QUICKA', 20 - QUICK_PLAY_PATRON_SEATS - 1)]),
      requests: [enterQuick()],
    })
    expect(claimedRoom(open)).toEqual(['quick-room-a'])
    // Seat 18 of 20 is the last one that is not held: the entrant keeps it.
    expect(open.body).toMatchObject({ ok: true, session: { roomCode: 'QUICKA', playerId: 'new-seat' } })
    expect(insertedRooms(open)).toEqual([])
  })

  it('carries the queue on list_public and marks its rooms', () => {
    const lobby = quickLobby('quick-room-a', 'QUICKA', 3)
    const playing = quickLobby('quick-room-p', 'QUICKP', 2, { status: 'live' })
    const summary = (id: string, status = 'lobby') => ({ room: { id, code: id.slice(0, 6).toUpperCase(), competition: 'brasileirao', status, capacity: 20, settings: { lobbyReadyAt: null } }, onlineHumans: 3 })
    const [step] = run({
      filterTables: true,
      rpc: { ...queueOpen, list_public_multiplayer_rooms: { body: { rooms: [summary('quick-room-a'), summary('custom-room')], activeRooms: [summary('quick-room-p', 'live'), summary('custom-live', 'live')] } } },
      tables: queueTables([lobby, playing, { ...quickLobby('custom-room', 'CUSTOM', 2), settings: {} }, { ...quickLobby('custom-live', 'CUSTLV', 2, { status: 'live' }), settings: {} }]),
      requests: [{ body: { action: 'list_public' } }],
    })
    expect(step.body.quickPlay).toMatchObject({ competition: 'brasileirao', capacity: 20, code: 'QUICKA', humans: 3, playing: 1, patronSeats: QUICK_PLAY_PATRON_SEATS })
    const rooms = step.body.rooms as { room: { id: string; settings: Row } }[]
    expect(rooms.find((entry) => entry.room.id === 'quick-room-a')?.room.settings.quickPlay).toEqual({ key: quickKey, version: 1, competition: 'brasileirao' })
    expect(rooms.find((entry) => entry.room.id === 'custom-room')?.room.settings).toEqual({ lobbyReadyAt: null })
    const active = step.body.activeRooms as { room: { id: string; settings: Row } }[]
    expect(active.find((entry) => entry.room.id === 'quick-room-p')?.room.settings.quickPlay).toEqual({ key: quickKey, version: 1, competition: 'brasileirao' })
    expect(active.find((entry) => entry.room.id === 'custom-live')?.room.settings).toEqual({ lobbyReadyAt: null })
  })

  it('still sends the listing, with a queue and no forming lobby, when the read of the queue fails', () => {
    const summary = { room: { id: 'quick-room-a', code: 'QUICKA', competition: 'brasileirao', status: 'lobby', capacity: 20, settings: { lobbyReadyAt: null } }, onlineHumans: 3 }
    const [step] = run({
      filterTables: true, failReads: ['multiplayer_rooms'],
      rpc: { ...queueOpen, list_public_multiplayer_rooms: { body: { rooms: [summary], activeRooms: [] } } },
      tables: queueTables([quickLobby('quick-room-a', 'QUICKA', 3)]),
      requests: [{ body: { action: 'list_public' } }],
    })
    expect(step.body).toMatchObject({ ok: true, rooms: [summary], quickPlay: { code: null, humans: 0, playing: 0, patronSeats: QUICK_PLAY_PATRON_SEATS } })
  })

  it('sends an old build to the update prompt before any write', () => {
    const [step] = run({ user, rpc: queueOpen, requests: [{ body: { action: 'enter_quick' }, auth: true }] })
    expect(step.body).toMatchObject({ ok: false, error: 'client-build-stale' })
    expect(step.writes).toEqual([])
    expect(step.rpcCalls).toEqual([])
  })
})

// The rotation of the queue holds every launched room competition (product direction of 30/11): the
// ones only a member creates and the ones of the season's create lock too. A lobby of the queue has
// no creator, so the queue opens it for an entrant of any tier and anyone sits in it; create_room
// keeps its rules. Every run is in season 7, while the create lock is on.
describe.skipIf(!denoAvailable)('"Jogar agora" plays every launched competition (Deno)', () => {
  const COMPETITIONS = [...new Set(QUICK_PLAY_ROTATION)]
  // A moment of season 7 inside the slot of the rotation that plays `competition`.
  const momentOf = (competition: QuickPlayCompetition): string => {
    const first = Math.ceil(Date.parse(SEASON_7_DAY) / QUICK_PLAY_SLOT_MS) * QUICK_PLAY_SLOT_MS
    for (let slot = 0; slot < QUICK_PLAY_ROTATION.length; slot++) {
      const at = first + slot * QUICK_PLAY_SLOT_MS + 7 * 60_000
      if (quickPlaySlot(at).competition === competition) return new Date(at).toISOString()
    }
    throw new Error(`no slot plays ${competition}`)
  }
  const FAR = '2027-06-01T03:00:00.000Z'
  const TIERS: [string, Row][] = [
    ['a free account', lockAccount({})],
    ['a member', lockAccount({ paid: true, paid_until: FAR })],
    ['a Patrono', lockAccount({ paid: true, paid_until: FAR, patron_until: FAR })],
  ]
  // What a request may try to choose: none of it reaches the lobby.
  const forged = { competition: 'worldcup', capacity: 8, visibility: 'private', stars: true, encyclopedia: true, playStyle: 'offensive', speed: 'normal', quickPlay: { key: 'quick:forged', version: 1, competition: 'english' } }
  const enterAt = (competition: QuickPlayCompetition, extra: Row = {}) => ({ ...enterQuick({ ...forged, ...extra }), now: momentOf(competition) })
  // A forming lobby of the queue as createRoom stores it, opened 4 minutes before `at`.
  const lobbyOf = (competition: QuickPlayCompetition, at: string, humans: number, id = 'quick-room-x', code = 'QUICKX'): Row => {
    const seen = new Date(Date.parse(at) - 20_000).toISOString()
    const opened = new Date(Date.parse(at) - 4 * 60_000).toISOString()
    return {
      id, code, status: 'lobby', visibility: 'public', engine_version: ENGINE_VERSION,
      competition, ...multiplayerCompetitionConfig(competition), capacity: MULTIPLAYER_ROOM_SIZES[competition][0],
      created_at: opened, updated_at: seen,
      settings: { quickPlay: { key: quickPlaySlot(Date.parse(opened)).key, version: 2, competition: quickPlayMarkCompetition(competition) }, roundSpeed: 'fast', ...(humans >= 2 ? { lobbyReadyAt: seen } : {}) },
      players: Array.from({ length: humans }, (_, index) => ({
        id: `${id}-seat-${index + 1}`, room_id: id, auth_user_id: quickUser(index + 1), is_cpu: false,
        draft_status: 'joined', slot_number: index + 1, last_seen_at: seen, joined_at: opened, display_name: `Jogador ${index + 1}`,
      })),
    }
  }
  const tablesOf = (rooms: Row[]) => ({ multiplayer_rooms: rooms, multiplayer_players: rooms.flatMap((room) => (room.players as Row[]).map((player) => ({ ...player }))) })

  it('finds a slot of season 7 for each of the 19 competitions', () => {
    expect(COMPETITIONS).toHaveLength(19)
    for (const competition of COMPETITIONS) {
      const at = Date.parse(momentOf(competition))
      expect(quickPlaySlot(at).competition).toBe(competition)
      expect(at).toBeGreaterThanOrEqual(multiplayerSeasonStartMs(7)!)
      expect(at).toBeLessThan(multiplayerSeasonStartMs(8)!)
    }
  })

  it.each(TIERS)('opens the lobby of every competition for %s, with nothing the request chose', (who, account) => {
    const steps = run({ user, filterTables: true, rpc: queueOpen, tables: { profiles: [account] }, requests: COMPETITIONS.map((competition) => enterAt(competition)) })
    expect(steps).toHaveLength(COMPETITIONS.length)
    for (const [index, step] of steps.entries()) {
      const competition = COMPETITIONS[index]
      const slot = quickPlaySlot(Date.parse(momentOf(competition)))
      // No gate of create_room answered: the function reached the insert. The fake returns no row,
      // so the creation stops right after it.
      expect(step.body, competition).toMatchObject({ ok: false, error: 'create-room-failed' })
      const inserted = insertedRooms(step)
      expect(inserted, competition).toHaveLength(1)
      for (const room of inserted) {
        expect(room, competition).toMatchObject({
          competition, ...multiplayerCompetitionConfig(competition), capacity: MULTIPLAYER_ROOM_SIZES[competition][0],
          visibility: 'public', engine_version: ENGINE_VERSION, creator_auth_user_id: userId,
        })
        expect(room.settings, competition).toEqual({
          ...(who === 'a free account' ? {} : { memberRoom: true }),
          quickPlay: { key: slot.key, version: 2, competition: QUICK_PLAY_V1_COMPETITIONS.includes(competition) ? competition : 'brasileirao' },
          roundSpeed: 'fast',
        })
        // Not an Arena room, not a Weekend League room.
        expect(room.competition).not.toBe('weekend')
        expect(room.settings).not.toHaveProperty('dailyChallenge')
        expect(room.settings).not.toHaveProperty('weekendEventId')
      }
    }
  })

  it('seats the free account that opens a Champions League lobby, and records the competition of the room', () => {
    const at = momentOf('champions')
    const mine = { id: 'new-seat', room_id: 'quick-room-x', auth_user_id: userId, is_cpu: false, draft_status: 'joined', slot_number: 1, last_seen_at: at, joined_at: at, display_name: 'Craque' }
    const opened = { ...lobbyOf('champions', at, 0), creator_auth_user_id: userId }
    const [step] = run({
      now: at, user, filterTables: true,
      rpc: { ...queueOpen, claim_multiplayer_room_seat: { body: mine }, reconcile_multiplayer_room_presence: { body: { ...opened, players: undefined } } },
      // No lobby is open; the reads after the claim find the room with the seat it took.
      tables: { profiles: [profile()], multiplayer_rooms: [], multiplayer_players: [] },
      inserts: { multiplayer_rooms: { ...opened, players: [] } },
      afterRpc: { claim_multiplayer_room_seat: { multiplayer_rooms: [{ ...opened, players: [mine] }] } },
      requests: [enterQuick(forged)],
    })
    expect(step.body).toMatchObject({ ok: true, session: { roomCode: 'QUICKX', playerId: 'new-seat' }, snapshot: { room: { competition: 'champions', league: 'champions', mode: 'champions', capacity: 36, visibility: 'public' } } })
    expect(insertedRooms(step)).toHaveLength(1)
    expect(insertedRooms(step)[0]).toMatchObject({ competition: 'champions', capacity: 36 })
    expect(claimedRoom(step)).toEqual(['quick-room-x'])
    expect(step.writes.filter((write) => write.table === 'multiplayer_quick_play_entries').map((write) => write.body))
      .toEqual([{ room_id: 'quick-room-x', user_id: userId, competition: 'champions', is_patron: false, opened_room: true }])
    expect(step.logs[0]).toMatchObject({ action: 'enter_quick', ok: true })
  })

  // The forming lobby is the queue, whatever the slot of the moment: nobody opens a second lobby
  // because the clock moved on, and the lobby keeps the competition it opened with.
  it.each(TIERS)('seats %s in the forming lobby of a member or Patrono competition, in a later slot of another one', (who, account) => {
    const ROOMS: QuickPlayCompetition[] = ['champions', 'libertadores', 'bundesliga', 'sudamericana', 'mls', 'brasileirao2026']
    const at = momentOf('brasileirao')
    expect(quickPlaySlot(Date.parse(at)).competition).toBe('brasileirao')
    const steps = run({
      now: at, user, filterTables: true,
      rpc: { ...seatRpc('quick-room-x'), list_public_multiplayer_rooms: { body: { rooms: [{ room: { id: 'quick-room-x', code: 'QUICKX', status: 'lobby', settings: { lobbyReadyAt: null } }, onlineHumans: 3 }], activeRooms: [] } } },
      tables: { profiles: [account] },
      requests: ROOMS.flatMap((competition) => [
        { body: { action: 'list_public' }, tables: tablesOf([lobbyOf(competition, at, 3)]) },
        enterQuick(forged),
      ]),
    })
    for (const [index, competition] of ROOMS.entries()) {
      const [listing, entry] = [steps[index * 2], steps[index * 2 + 1]]
      expect(listing.body.quickPlay, competition).toMatchObject({
        competition, capacity: MULTIPLAYER_ROOM_SIZES[competition][0], code: 'QUICKX', humans: 3,
        // The next lobby opens with the slot of the moment, and says so.
        nextCompetition: quickPlaySlot(Date.parse(at)).next,
      })
      const listed = (listing.body.rooms as { room: { settings: Row } }[])[0].room.settings.quickPlay as Row
      expect(listed, competition).toMatchObject({ version: 2, competition: quickPlayMarkCompetition(competition) })
      expect(entry.body, competition).toMatchObject({ ok: true, session: { roomCode: 'QUICKX', playerId: 'new-seat' }, snapshot: { room: { competition, capacity: MULTIPLAYER_ROOM_SIZES[competition][0] } } })
      expect(claimedRoom(entry), competition).toEqual(['quick-room-x'])
      // No second lobby, and no write to the room: it plays what it opened with.
      expect(insertedRooms(entry), competition).toEqual([])
      expect(entry.writes.filter((write) => write.table === 'multiplayer_rooms'), competition).toEqual([])
      expect(entry.writes.filter((write) => write.table === 'multiplayer_quick_play_entries').map((write) => write.body), competition)
        .toEqual([{ room_id: 'quick-room-x', user_id: userId, competition, is_patron: who === 'a Patrono', opened_room: false }])
    }
  })

  it('says the competition of the next lobby when none is forming', () => {
    const steps = run({
      filterTables: true, rpc: { ...queueOpen, list_public_multiplayer_rooms: { body: { rooms: [], activeRooms: [] } } },
      tables: { profiles: [], multiplayer_rooms: [], multiplayer_players: [] },
      requests: COMPETITIONS.map((competition) => ({ body: { action: 'list_public' }, now: momentOf(competition) })),
    })
    for (const [index, step] of steps.entries()) {
      const slot = quickPlaySlot(Date.parse(momentOf(COMPETITIONS[index])))
      expect(step.body.quickPlay, COMPETITIONS[index]).toEqual({
        competition: COMPETITIONS[index], capacity: MULTIPLAYER_ROOM_SIZES[COMPETITIONS[index]][0], code: null, humans: 0, lobbyReadyAt: null,
        playing: 0, nextCompetition: slot.next, slotEndsAt: new Date(slot.endsAt).toISOString(), patronSeats: QUICK_PLAY_PATRON_SEATS,
      })
    }
  })

  // create_room at the very moments the queue opens those lobbies: the member list and the create
  // lock answer as before, and a quickPlay in the request marks nothing. The seven competitions of
  // season 7 are Patrono rooms; the Libertadores is a member room (owner's decision of 2026-11-30).
  const LOCKED_7 = { bundesliga: 'patron-required', seriea: 'patron-required', ligue1: 'patron-required', ligamx: 'patron-required', argentina: 'patron-required', mls: 'patron-required' }
  const PATRON_7 = { bundesliga: 'created', seriea: 'created', ligue1: 'created', ligamx: 'created', argentina: 'created', mls: 'created' }
  it.each([
    ['a free account', TIERS[0][1], { champions: 'member-required', libertadores: 'member-required', sudamericana: 'member-required', ...LOCKED_7, worldcup: 'created' }],
    ['a member', TIERS[1][1], { champions: 'created', libertadores: 'created', sudamericana: 'patron-required', ...LOCKED_7, worldcup: 'created' }],
    ['a Patrono', TIERS[2][1], { champions: 'created', libertadores: 'created', sudamericana: 'created', ...PATRON_7, worldcup: 'created' }],
  ] as [string, Row, Record<string, string>][])('keeps the rules of create_room for %s while the queue opens the same competitions', (_who, account, expected) => {
    const rooms = Object.keys(expected) as QuickPlayCompetition[]
    // The seven Patrono rooms of season 7 are all here, and the Libertadores is not one of them.
    expect([...Object.keys(LOCKED_7), 'sudamericana'].sort()).toEqual([...multiplayerCreateLockedCompetitions(Date.parse(SEASON_7_DAY), 'patron')].sort())
    const steps = run({
      user, filterTables: true, rpc: queueOpen, tables: { profiles: [account] },
      requests: rooms.flatMap((competition) => [
        enterAt(competition),
        { body: { ...lockCreate(competition).body, quickPlay: { key: 'quick:forged', version: 2, competition } }, auth: true },
      ]),
    })
    for (const [index, competition] of rooms.entries()) {
      const [queue, manual] = [steps[index * 2], steps[index * 2 + 1]]
      expect(insertedRooms(queue).length, competition).toBeGreaterThan(0)
      for (const room of insertedRooms(queue)) expect(room, competition).toMatchObject({ competition, settings: { quickPlay: { version: 2 } } })
      expect(lockOutcome(manual), competition).toBe(expected[competition])
      if (expected[competition] !== 'created') {
        expect(manual.writes, competition).toEqual([])
        expect(manual.logs[0], competition).toMatchObject({ action: 'create_room', ok: false, error: expected[competition] })
      }
      for (const room of insertedRooms(manual)) expect(room.settings, competition).not.toHaveProperty('quickPlay')
    }
  })

  it('refuses a request that names the Weekend League, and leaves both event queues as they are', () => {
    const at = momentOf('euro')
    const steps = run({
      now: at, user, filterTables: true, rpc: queueOpen, tables: { profiles: [profile()] },
      requests: [
        enterQuick({ competition: 'weekend' }),
        enterQuick({ weekendEventId: '2026-12-05' }),
        // The Arena flag of a request opens no Arena room through the queue.
        enterQuick({ dailyChallenge: true }),
        { body: { action: 'create_room', competition: 'weekend', capacity: 32, visibility: 'public', clientBuildId: CLIENT_BUILD_ID }, auth: true },
      ],
    })
    for (const step of [steps[0], steps[1], steps[3]]) {
      expect(step.body).toMatchObject({ ok: false, error: 'weekend-queue-only' })
      expect(step.writes).toEqual([])
    }
    expect(insertedRooms(steps[2]).length).toBeGreaterThan(0)
    for (const room of insertedRooms(steps[2])) {
      expect(room).toMatchObject({ competition: 'euro', capacity: 24 })
      expect(room.settings).toEqual({ quickPlay: { key: quickPlaySlot(Date.parse(at)).key, version: 2, competition: 'brasileirao' }, roundSpeed: 'fast' })
    }
  })

  // A store app plays only what its binary declares (_shared/competitionLaunch.ts): the leagues of
  // engine v8 from 1.0.3 on. The queue asks an older app to update; it opens no other competition
  // for it, so what a request says about its app never picks the competition.
  it('asks an app of an older binary to update where the lobby is of a league it does not declare', () => {
    const at = momentOf('bundesliga')
    const old = { clientPlatform: 'ios', clientStoreVersion: '1.0.2' }
    const forming = lobbyOf('bundesliga', at, 3)
    const steps = run({
      now: at, user, filterTables: true, rpc: seatRpc('quick-room-x'), tables: { profiles: [profile()] },
      requests: [
        // No lobby is forming: the slot is the Bundesliga's.
        enterQuick(old),
        enterQuick({ clientPlatform: 'android' }),
        enterQuick({ clientPlatform: 'ios', clientStoreVersion: '1.0.3' }),
        enterQuick({ clientPlatform: 'web' }),
        // A Bundesliga lobby is forming.
        { ...enterQuick(old), tables: tablesOf([forming]) },
        enterQuick({ clientPlatform: 'ios', clientStoreVersion: '2.0' }),
        // The slot of a competition every binary has: the old app opens its lobby.
        { ...enterQuick(old), tables: tablesOf([]), now: momentOf('worldcup') },
        // And sits in a forming lobby of one.
        { ...enterQuick(old), tables: tablesOf([lobbyOf('champions', momentOf('worldcup'), 3)]) },
      ],
    })
    for (const step of [steps[0], steps[1], steps[4]]) {
      expect(step.body).toMatchObject({ ok: false, error: 'app-update-required' })
      expect(step.logs[0]).toMatchObject({ action: 'enter_quick', ok: false, error: 'app-update-required' })
      expect(step.writes).toEqual([])
      expect(claimedRoom(step)).toEqual([])
    }
    for (const step of [steps[2], steps[3]]) {
      expect(insertedRooms(step).length).toBeGreaterThan(0)
      for (const room of insertedRooms(step)) expect(room).toMatchObject({ competition: 'bundesliga', capacity: 18 })
    }
    expect(steps[5].body).toMatchObject({ ok: true, session: { roomCode: 'QUICKX' } })
    expect(insertedRooms(steps[6]).length).toBeGreaterThan(0)
    for (const room of insertedRooms(steps[6])) expect(room).toMatchObject({ competition: 'worldcup', capacity: 48 })
    expect(steps[7].body).toMatchObject({ ok: true, session: { roomCode: 'QUICKX' }, snapshot: { room: { competition: 'champions' } } })
  })

  it(`holds the last ${QUICK_PLAY_PATRON_SEATS} seats for a Patrono in a lobby of any size`, () => {
    // 36 seats (Champions League) and 18 (Bundesliga): the rule reads the room, not a list.
    for (const competition of ['champions', 'bundesliga'] as const) {
      const at = momentOf('worldcup')
      const capacity = MULTIPLAYER_ROOM_SIZES[competition][0]
      const almostFull = lobbyOf(competition, at, capacity - QUICK_PLAY_PATRON_SEATS)
      const [free] = run({ now: at, user, filterTables: true, rpc: seatRpc('quick-room-x'), tables: { profiles: [profile()], ...tablesOf([almostFull]) }, requests: [enterQuick()] })
      // Without Patrono the entrant opens the next lobby, with the competition of the slot.
      expect(claimedRoom(free), competition).toEqual([])
      expect(insertedRooms(free).length, competition).toBeGreaterThan(0)
      for (const room of insertedRooms(free)) expect(room, competition).toMatchObject({ competition: 'worldcup' })
      const [patron] = run({ now: at, user, filterTables: true, rpc: seatRpc('quick-room-x', capacity - QUICK_PLAY_PATRON_SEATS + 1), tables: { profiles: [TIERS[2][1]], ...tablesOf([almostFull]) }, requests: [enterQuick()] })
      expect(patron.body, competition).toMatchObject({ ok: true, session: { roomCode: 'QUICKX' } })
      expect(claimedRoom(patron), competition).toEqual(['quick-room-x'])
      expect(insertedRooms(patron), competition).toEqual([])
    }
  })
})

// The queue ships ahead of its day and opens with engine v8, at the start of season 7, read from the
// database (supabase/functions/_shared/multiplayerQuickPlayLaunch.ts). Every answer says when it
// opens: that field is how a client knows the server has the queue.
describe.skipIf(!denoAvailable)('"Jogar agora" opens with season 7 (Deno)', () => {
  const later = new Date(Date.now() + 86_400_000).toISOString()
  const notYet = { engine_version_starts_at: { body: later } }
  const listing = { list_public_multiplayer_rooms: { body: { rooms: [{ room: { id: 'quick-room-a', code: 'QUICKA', competition: 'brasileirao', status: 'lobby', capacity: 20, settings: { lobbyReadyAt: null } }, onlineHumans: 3 }], activeRooms: [] } } }

  it('refuses enter_quick before the start, logs why and writes nothing', () => {
    const [step] = run({ user, filterTables: true, rpc: { ...seatRpc('quick-room-a'), ...notYet }, tables: queueTables([quickLobby('quick-room-a', 'QUICKA', 3)]), requests: [enterQuick()] })
    expect(step.body).toMatchObject({ ok: false, error: 'quick-play-not-live', quickPlayStartsAt: new Date(later).toISOString() })
    expect(step.logs[0]).toMatchObject({ action: 'enter_quick', error: 'quick-play-not-live' })
    expect(step.writes).toEqual([])
    expect(claimedRoom(step)).toEqual([])
    // The moment came from the database, and nothing else was asked of it.
    expect(step.rpcCalls.map((call) => call.name)).toEqual(['engine_version_starts_at'])
  })

  it('sends no queue on list_public before the start, and reads no queue room', () => {
    const [step] = run({ filterTables: true, rpc: { ...notYet, ...listing }, tables: queueTables([quickLobby('quick-room-a', 'QUICKA', 3)]), requests: [{ body: { action: 'list_public' } }] })
    expect(step.body).toMatchObject({ ok: true, quickPlayStartsAt: new Date(later).toISOString() })
    expect(step.body).not.toHaveProperty('quickPlay')
    const rooms = step.body.rooms as { room: { settings: Row } }[]
    expect(rooms[0].room.settings).toEqual({ lobbyReadyAt: null })
    expect(step.selects.filter((select) => select.startsWith('multiplayer_rooms:'))).toEqual([])
  })

  it('opens at the start, with no deploy: the same requests after it', () => {
    const steps = run({
      user, filterTables: true, rpc: { ...seatRpc('quick-room-a'), ...listing },
      tables: queueTables([quickLobby('quick-room-a', 'QUICKA', 3)]),
      requests: [{ body: { action: 'list_public' } }, enterQuick()],
    })
    expect(steps[0].body).toMatchObject({ ok: true, quickPlayStartsAt: new Date(STARTED).toISOString(), quickPlay: { code: 'QUICKA', humans: 3 } })
    expect(steps[1].body).toMatchObject({ ok: true, session: { roomCode: 'QUICKA' }, quickPlayStartsAt: new Date(STARTED).toISOString() })
  })

  it('says when the queue opens on every answer, also an error and a public read', () => {
    const steps = run({
      user, rpc: { ...notYet, enter_weekend_league: { body: { watchCode: 'WATCH1' } } },
      requests: [
        // The first request of an instance has not read the database yet: the constant stands in.
        { body: { action: 'weekend_status' } },
        { body: { action: 'enter_weekend', clientBuildId: CLIENT_BUILD_ID, liveDraft: 1, weekendGroups: 1, weekendRotation: 1 }, auth: true },
        { body: { action: 'weekend_status' } },
        { body: { action: 'no-such-action', clientBuildId: CLIENT_BUILD_ID }, auth: true },
      ],
    })
    expect(steps[0].body.quickPlayStartsAt).toBe(new Date(ENGINE_VERSION_STARTS_AT).toISOString())
    for (const step of steps.slice(1)) expect(step.body.quickPlayStartsAt).toBe(new Date(later).toISOString())
    expect(steps[3].body.ok).toBe(false)
  })

  it('falls back to ENGINE_VERSION_STARTS_AT when the database does not answer', () => {
    const [step] = run({ user, filterTables: true, rpc: { ...seatRpc('quick-room-a'), engine_version_starts_at: { status: 500, body: { message: 'boom' } } }, tables: queueTables([quickLobby('quick-room-a', 'QUICKA', 3)]), requests: [enterQuick()] })
    expect(step.body.quickPlayStartsAt).toBe(new Date(ENGINE_VERSION_STARTS_AT).toISOString())
    // The test runs on any day: before the constant the queue is closed, from it on it is open.
    if (engineVersionAt(Date.now()) === ENGINE_VERSION) expect(step.body).toMatchObject({ ok: true, session: { roomCode: 'QUICKA' } })
    else expect(step.body).toMatchObject({ ok: false, error: 'quick-play-not-live' })
  })
})

// Gift notices (migrations 0126 and 0238): an event names the accounts of the payer and of the
// recipient, and both reads of a room show the name each account has now. A name reset renames the
// seat rows and the profile of the account, and settings.giftEvents stays as the payment wrote it.
describe.skipIf(!denoAvailable)('gift notices of a room after a name reset (Deno)', () => {
  const payerAccount = '66666666-6666-4666-8666-666666666661'
  const friendAccount = '66666666-6666-4666-8666-666666666662'
  const nextAccount = '66666666-6666-4666-8666-666666666663'
  const goneAccount = '66666666-6666-4666-8666-666666666664'
  const OLD_PAYER = 'Nome Antigo Pagador'
  const OLD_FRIEND = 'Nome Antigo Amiga'
  const giftAt = '2026-11-25T07:02:51.897Z'
  const stored = (id: string, extra: Row = {}): Row => ({
    id, at: giftAt, tier: 'member', payerName: OLD_PAYER, recipientName: OLD_FRIEND,
    payerUserId: payerAccount, recipientUserId: friendAccount, ...extra,
  })
  const seatRow = (index: number, account: string, name: string, extra: Row = {}): Row => {
    const seen = new Date().toISOString()
    return {
      id: `77777777-7777-4777-8777-77777777777${index}`, room_id: roomId, auth_user_id: account, is_cpu: false,
      draft_status: 'pending', slot_number: index, display_name: name, last_seen_at: seen, joined_at: seen, ...extra,
    }
  }
  const giftRoom = (giftEvents: Row[], players: Row[]): Row => {
    const seen = new Date().toISOString()
    return {
      ...room(),
      visibility: 'public', league: 'worldcup', mode: 'groups', capacity: 8, seed: 1,
      engine_version: PREVIOUS_ENGINE_VERSION, host_player_id: players[0].id, current_round: 0, live_state: null,
      created_at: seen, updated_at: seen, started_at: null,
      // Humans online: the lobby timer runs, so the lobby has no cleanup work.
      settings: { lobbyReadyAt: seen, giftEvents },
      players,
    }
  }
  const getRoom = (snapshotVersion?: string) => ({ body: { action: 'get_room', code: roomCode, ...(snapshotVersion ? { snapshotVersion } : {}) } })
  const notices = (step: StepResult) => ((step.body.snapshot as Row).room as Row).settings as { giftEvents?: Row[] }
  const giftNameReads = (step: StepResult) => step.selects.filter((select) => select === 'profiles:id,display_name')
  // The same request again with the version the first answer gave: the lean read must agree.
  const readTwice = (tables: Record<string, Row[]>) => {
    const [first] = run({ filterTables: true, tables, requests: [getRoom()] })
    expect(first.body).toMatchObject({ ok: true })
    const version = String(first.body.snapshotVersion)
    const [second] = run({ filterTables: true, tables, requests: [getRoom(version)] })
    return { first, second }
  }

  it('shows the reset name of the payer and of the recipient from their seats, and no account id', () => {
    // Both accounts were reset after the gift: the seat rows hold the new names, the event the old ones.
    const players = [
      seatRow(1, payerAccount, 'Jogador421BBD5BF60041BB'),
      seatRow(2, friendAccount, 'Jogador4B8B4A482E784E77'),
    ]
    const { first, second } = readTwice({ multiplayer_rooms: [giftRoom([stored('gift-a')], players)] })
    expect(notices(first).giftEvents).toEqual([{
      id: 'gift-a', at: giftAt, tier: 'member',
      payerName: 'Jogador421BBD5BF60041BB', recipientName: 'Jogador4B8B4A482E784E77',
    }])
    const sent = JSON.stringify(first.body)
    for (const hidden of [OLD_PAYER, OLD_FRIEND, payerAccount, friendAccount, 'payerUserId', 'recipientUserId']) {
      expect(sent, hidden).not.toContain(hidden)
    }
    // Every account of the notice has a seat row: the names cost no read.
    expect(giftNameReads(first)).toEqual([])
    expect(second.body).toMatchObject({ ok: true, unchanged: true })
    expect(giftNameReads(second)).toEqual([])
  })

  it('follows each side on its own: a reset payer next to a recipient who kept the name', () => {
    const tables = (payerName: string, friendName: string) => ({
      multiplayer_rooms: [giftRoom([stored('gift-a')], [seatRow(1, payerAccount, payerName), seatRow(2, friendAccount, friendName)])],
    })
    const [before] = run({ filterTables: true, tables: tables(OLD_PAYER, OLD_FRIEND), requests: [getRoom()] })
    const [payerReset] = run({ filterTables: true, tables: tables('Jogador421BBD5BF60041BB', OLD_FRIEND), requests: [getRoom()] })
    const [friendReset] = run({ filterTables: true, tables: tables(OLD_PAYER, 'Jogador4B8B4A482E784E77'), requests: [getRoom()] })
    expect(notices(before).giftEvents?.[0]).toMatchObject({ payerName: OLD_PAYER, recipientName: OLD_FRIEND })
    expect(notices(payerReset).giftEvents?.[0]).toMatchObject({ payerName: 'Jogador421BBD5BF60041BB', recipientName: OLD_FRIEND })
    expect(notices(friendReset).giftEvents?.[0]).toMatchObject({ payerName: OLD_PAYER, recipientName: 'Jogador4B8B4A482E784E77' })
    // The reset changes the version, so an open room reads the new notice on its next poll.
    expect(new Set([before, payerReset, friendReset].map((step) => step.body.snapshotVersion)).size).toBe(3)
  })

  it('reads the profile of an account whose seat row went to the next player, and never names that player', () => {
    // The payer left the lobby and the next player took the row (0075). The payer was reset later:
    // only the profile holds the new name. A third account of a notice no longer exists.
    const players = [
      seatRow(1, nextAccount, 'Novo Ocupante'),
      seatRow(2, friendAccount, OLD_FRIEND),
    ]
    const tables = {
      multiplayer_rooms: [giftRoom([stored('gift-a'), stored('gift-b', { payerUserId: goneAccount, payerName: 'Conta Apagada' })], players)],
      profiles: [
        { id: payerAccount, display_name: 'Jogador421BBD5BF60041BB' },
        { id: nextAccount, display_name: 'Novo Ocupante' },
        { id: friendAccount, display_name: 'Perfil Da Amiga' },
      ],
    }
    const { first, second } = readTwice(tables)
    expect(notices(first).giftEvents).toEqual([
      { id: 'gift-a', at: giftAt, tier: 'member', payerName: 'Jogador421BBD5BF60041BB', recipientName: OLD_FRIEND },
      { id: 'gift-b', at: giftAt, tier: 'member', payerName: 'Jogador', recipientName: OLD_FRIEND },
    ])
    expect(JSON.stringify(notices(first))).not.toContain('Novo Ocupante')
    expect(JSON.stringify(first.body)).not.toContain(OLD_PAYER)
    expect(JSON.stringify(first.body)).not.toContain('Conta Apagada')
    expect(giftNameReads(first)).toHaveLength(1)
    // The lean read names the accounts the same way, or every poll would fetch the whole room.
    expect(second.body).toMatchObject({ ok: true, unchanged: true })
    expect(giftNameReads(second)).toHaveLength(1)
  })

  it('keeps an event from before the migration with the names it holds', () => {
    const old: Row = { id: 'gift-old', at: giftAt, tier: 'patron', payerName: OLD_PAYER, recipientName: OLD_FRIEND }
    const players = [seatRow(1, payerAccount, 'Jogador421BBD5BF60041BB'), seatRow(2, friendAccount, OLD_FRIEND)]
    const { first, second } = readTwice({ multiplayer_rooms: [giftRoom([old], players)] })
    expect(notices(first).giftEvents).toEqual([old])
    expect(giftNameReads(first)).toEqual([])
    expect(second.body).toMatchObject({ ok: true, unchanged: true })
  })
})

// Room limits across both runtimes (migration 0250, _shared/multiplayerRoomLimits.ts): the legacy
// create and join count the Durable Object rooms of the directory, read by mp_room_live_rooms.
// tests/deno/mpRoomLiveRoomsDb.ts runs that function against the db:verify database.
describe.skipIf(!denoAvailable)('legacy room limits count the Durable Object rooms (Deno)', () => {
  const NOW = SEASON_7_DAY
  const member = lockAccount({ paid: true })
  const liveRooms = (fields: Row = {}) => ({ body: [{ hosts_directory_room: false, directory_joined: 0, legacy_joined: 0, ...fields }] })
  const notFound = { status: 404, body: { code: 'PGRST202', message: 'Could not find the function public.mp_room_live_rooms(p_code, p_user_id) in the schema cache' } }
  const failing = { status: 500, body: { code: 'XX000', message: 'live rooms read failed' } }
  const liveCalls = (step: StepResult) => step.rpcCalls.filter((call) => call.name === 'mp_room_live_rooms')

  const createWith = (answer: { status?: number; body: unknown } | undefined) => {
    const mine = { id: seatId, room_id: roomId, auth_user_id: userId, is_cpu: false, draft_status: 'pending', slot_number: 1, display_name: 'Seat 1' }
    const stored = {
      id: roomId, code: roomCode, status: 'lobby', visibility: 'public', engine_version: ENGINE_VERSION, competition: 'worldcup', ...multiplayerCompetitionConfig('worldcup'),
      capacity: MULTIPLAYER_ROOM_SIZES.worldcup[0], settings: {}, creator_auth_user_id: userId, updated_at: NOW, players: [mine],
    }
    const [step] = run({
      now: NOW,
      user,
      tables: { profiles: [member], multiplayer_rooms: [stored] },
      rpc: {
        engine_version_starts_at: { body: STARTED },
        claim_multiplayer_room_seat: { body: mine },
        ...(answer ? { mp_room_live_rooms: answer } : {}),
      },
      inserts: { multiplayer_rooms: { ...stored, players: [] } },
      requests: [lockCreate('worldcup')],
    })
    return step
  }

  // A room of another account (the host) where the account joins by code. `legacySeats` are seats
  // the account holds in other legacy rooms, each created by another account and live.
  const joinWith = (answer: { status?: number; body: unknown } | undefined, legacySeats = 0) => {
    const host = { id: targetId, room_id: roomId, auth_user_id: otherUserId, is_cpu: false, draft_status: 'pending', slot_number: 1, display_name: 'Seat 1' }
    const mine = { id: seatId, room_id: roomId, auth_user_id: userId, is_cpu: false, draft_status: 'pending', slot_number: 2, display_name: 'Seat 2' }
    const stored = {
      id: roomId, code: roomCode, status: 'lobby', visibility: 'public', engine_version: ENGINE_VERSION, competition: 'worldcup', ...multiplayerCompetitionConfig('worldcup'),
      capacity: MULTIPLAYER_ROOM_SIZES.worldcup[0], settings: {}, creator_auth_user_id: otherUserId, updated_at: NOW, players: [host],
    }
    const others = Array.from({ length: legacySeats }, (_, index) => `aaaaaaaa-aaaa-4aaa-8aaa-00000000000${index + 1}`)
    const [step] = run({
      now: NOW,
      user,
      filterTables: true,
      tables: {
        profiles: [member],
        multiplayer_rooms: [
          stored,
          ...others.map((id, index) => ({ id, code: `OTHER${index}`, status: 'lobby', creator_auth_user_id: otherUserId, updated_at: NOW })),
        ],
        multiplayer_players: others.map((id, index) => ({ id: `bbbbbbbb-bbbb-4bbb-8bbb-00000000000${index + 1}`, room_id: id, auth_user_id: userId, is_cpu: false, draft_status: 'pending' })),
      },
      rpc: {
        engine_version_starts_at: { body: STARTED },
        claim_multiplayer_room_seat: { body: mine },
        reconcile_multiplayer_room_presence: { body: stored },
        ...(answer ? { mp_room_live_rooms: answer } : {}),
      },
      requests: [{ body: { action: 'join_room', code: roomCode, clientBuildId: CLIENT_BUILD_ID, clientPlatform: 'web' }, auth: true }],
    })
    return step
  }
  const claimed = (step: StepResult) => step.rpcCalls.some((call) => call.name === 'claim_multiplayer_room_seat')

  it('refuses a create while the account hosts a Durable Object room, and writes nothing', () => {
    const step = createWith(liveRooms({ hosts_directory_room: true }))
    expect(step.body).toMatchObject({ ok: false, error: 'create-limit-active' })
    expect(lockRoomInserts(step)).toEqual([])
    expect(liveCalls(step)).toEqual([{ name: 'mp_room_live_rooms', args: { p_user_id: userId, p_code: null } }])
  })

  it('creates the room when the account hosts none; joined rooms of either runtime do not count for the create', () => {
    for (const fields of [{}, { directory_joined: 2, legacy_joined: 2 }]) {
      const step = createWith(liveRooms(fields))
      expect(step.body, JSON.stringify(fields)).toMatchObject({ ok: true, session: { roomCode, playerId: seatId } })
      expect(lockRoomInserts(step)).toHaveLength(1)
      expect(liveCalls(step)).toHaveLength(1)
    }
  })

  it('refuses a join while the account sits in 2 Durable Object rooms it does not host, before the seat claim', () => {
    const step = joinWith(liveRooms({ directory_joined: 2 }))
    expect(step.body).toMatchObject({ ok: false, error: 'join-limit-active' })
    expect(claimed(step)).toBe(false)
    expect(liveCalls(step)).toEqual([{ name: 'mp_room_live_rooms', args: { p_user_id: userId, p_code: null } }])
  })

  it('adds the Durable Object rooms to the legacy rooms joined: 1 + 1 is the limit, 1 + 0 and 0 + 1 are not', () => {
    expect(joinWith(liveRooms({ directory_joined: 1 }), 1).body).toMatchObject({ ok: false, error: 'join-limit-active' })
    for (const [directory, legacy] of [[1, 0], [0, 1], [0, 0]]) {
      const step = joinWith(liveRooms({ directory_joined: directory }), legacy)
      expect(step.body, `${directory} + ${legacy}`).toMatchObject({ ok: true, session: { roomCode, playerId: seatId } })
      expect(claimed(step)).toBe(true)
    }
    // The function's own count of legacy rooms and its hosted flag are the ticket route's: the Edge
    // Function counts its legacy rooms itself (with its MULTIPLAYER_ABANDONED_ROOM_MS).
    expect(joinWith(liveRooms({ legacy_joined: 2, hosts_directory_room: true })).body).toMatchObject({ ok: true })
  })

  it('refuses 2 legacy rooms as before, without asking about the directory', () => {
    const step = joinWith(liveRooms(), 2)
    expect(step.body).toMatchObject({ ok: false, error: 'join-limit-active' })
    expect(liveCalls(step)).toEqual([])
  })

  it('counts nothing in the directory when the function is not there yet (deployed before 0250), and says so', () => {
    const created = createWith(notFound)
    expect(created.body).toMatchObject({ ok: true })
    expect(created.warns.some((line) => line.includes('mp-room-live-rooms-missing'))).toBe(true)
    const joined = joinWith(notFound, 1)
    expect(joined.body).toMatchObject({ ok: true })
    expect(claimed(joined)).toBe(true)
    // No RPC answer at all (an empty body) counts nothing either.
    expect(createWith(undefined).body).toMatchObject({ ok: true })
  })

  it('fails the create and the join on any other error of the read, as the legacy reads do', () => {
    const created = createWith(failing)
    expect(created.body.ok).toBe(false)
    expect(lockRoomInserts(created)).toEqual([])
    const joined = joinWith(failing)
    expect(joined.body.ok).toBe(false)
    expect(claimed(joined)).toBe(false)
  })
})

// "Jogar agora": the catalog a NEW lobby of the queue is born with (migration 0264,
// _shared/multiplayerQuickPlayAdmission.ts). The policy row of the competition decides before the
// insert, never the entrant: on, with the object of E read and verified, the lobby is born on E and
// only an app that reads E opens it or sits in it; with the object unreadable it is born on A for
// everyone. A lobby that exists keeps what it was born with. The fake holds the policy row; the
// trigger and the claim of the database are in supabase/tests/quick-play-catalog-admission.sql and
// tests/deno/quickPlayCatalogAdmissionDb.ts.
describe.skipIf(!denoAvailable)('"Jogar agora": the Bundesliga lobby on E (Deno)', () => {
  const E = BUNDESLIGA_POSITIONS_CATALOG_REVISION
  const eRef = catalogPoolRef('multi-bundesliga', E)!
  const POLICY = 'multiplayer_quick_play_catalog_policy'
  const chainCode = (previous: string | null) => quickPlayLobbyCode('service-role-key', previous)
  const UNIQUE = { multiplayer_rooms: [['code'], ['creator_auth_user_id', 'client_request_id']] }
  const iso = (ms: number) => new Date(ms).toISOString()
  // A Bundesliga slot of season 7, and the slot after it (another competition).
  const slotStart = (() => {
    const first = Math.ceil(Date.parse(SEASON_7_DAY) / QUICK_PLAY_SLOT_MS) * QUICK_PLAY_SLOT_MS
    for (let slot = 0; slot < 2 * QUICK_PLAY_ROTATION.length; slot++) {
      if (quickPlaySlot(first + slot * QUICK_PLAY_SLOT_MS).competition === 'bundesliga') return first + slot * QUICK_PLAY_SLOT_MS
    }
    throw new Error('no Bundesliga slot')
  })()
  const AT = iso(slotStart + 60_000)
  const NEXT = iso(slotStart + QUICK_PLAY_SLOT_MS + 1_000)
  const nextCompetition = quickPlaySlot(Date.parse(NEXT)).competition
  // What the app of a request says it reads: the E reader, the build before it, protocol alone, nothing.
  const protocol = { catalogRevisionProtocol: 1, catalogRevisionCapability: POSITION_CATALOG_REVISION }
  const readsE = { ...protocol, catalogRevisionCapabilities: [POSITION_CATALOG_REVISION, BUNDESLIGA_HISTORY_CATALOG_REVISION, SUDAMERICANA_EXPANSION_CATALOG_REVISION, E] }
  const readsBCD = { ...protocol, catalogRevisionCapabilities: [POSITION_CATALOG_REVISION, BUNDESLIGA_HISTORY_CATALOG_REVISION, SUDAMERICANA_EXPANSION_CATALOG_REVISION] }
  const APPS_WITHOUT_E: [string, Row][] = [['no protocol', {}], ['protocol alone', { catalogRevisionProtocol: 1 }], ['the release of B', protocol], ['B, C and D', readsBCD]]
  const policy = (enabled: boolean, generation = 7, extra: Row = {}) => ({
    competition: 'bundesliga', engine_version: 8, catalog_revision: E, pool_group: 'multi-bundesliga', pool_digest: eRef.contentHash, enabled, generation, ...extra,
  })
  let dir = ''
  let eStorage: Record<string, string> = {}
  const eDownload = `GET /storage/v1/object/replay-pools/${eRef.path}`

  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), 'mp-quick-admission-'))
    eStorage = { [`replay-pools/${eRef.path}`]: join(exportCatalogRevision(dir, E), eRef.path) }
  }, 240_000)
  afterAll(() => {
    if (dir) rmSync(dir, { recursive: true, force: true })
  })

  // A Bundesliga lobby of the queue as the database stores it, opened `ageMs` before `at`.
  const lobby = (at: string, code: string, id: string, humans: number, admission: string | null, ageMs = 5_000, extra: Row = {}): Row => {
    const opened = iso(Date.parse(at) - ageMs)
    return {
      id, code, status: 'lobby', visibility: 'public', engine_version: 8,
      competition: 'bundesliga', ...multiplayerCompetitionConfig('bundesliga'), capacity: MULTIPLAYER_ROOM_SIZES.bundesliga[0],
      created_at: opened, updated_at: opened, creator_auth_user_id: quickUser(1), client_request_id: `their-request-${id}`, replay_pool_hash: null,
      settings: { ...(admission ? { catalogAdmission: admission } : {}), quickPlay: { key: quickPlaySlot(Date.parse(opened)).key, version: 2, competition: quickPlayMarkCompetition('bundesliga') }, roundSpeed: 'fast' },
      players: Array.from({ length: humans }, (_, index) => ({
        id: `${id}-seat-${index + 1}`, room_id: id, auth_user_id: quickUser(index + 1), is_cpu: false,
        draft_status: 'joined', slot_number: index + 1, last_seen_at: at, joined_at: opened, display_name: `Jogador ${index + 1}`,
      })),
      ...extra,
    }
  }
  const mySeat = (room: Row, at: string): Row => ({ id: 'new-seat', room_id: room.id, auth_user_id: userId, is_cpu: false, draft_status: 'joined', slot_number: (room.players as Row[]).length + 1, last_seen_at: at, joined_at: at, display_name: 'Craque' })
  const roomsAndSeats = (rooms: Row[]) => ({ multiplayer_rooms: rooms, multiplayer_players: rooms.flatMap((room) => (room.players as Row[]).map((player) => ({ ...player }))) })
  const seatIn = (room: Row, at: string) => ({
    rpc: { ...queueOpen, claim_multiplayer_room_seat: { body: mySeat(room, at) }, reconcile_multiplayer_room_presence: { body: { ...room, players: undefined } } },
    afterRpc: { claim_multiplayer_room_seat: roomsAndSeats([{ ...room, players: [...(room.players as Row[]), mySeat(room, at)] }]) },
  })
  const emptyQueue = (rows: Row[]) => ({ profiles: [profile()], multiplayer_rooms: [], multiplayer_players: [], [POLICY]: rows })
  const claims = (step: StepResult) => step.rpcCalls.filter((call) => call.name === 'claim_multiplayer_room_seat')
  const seatCalls = (step: StepResult) => step.rpcCalls.map((call) => call.name).filter((name) => name === 'claim_multiplayer_room_seat' || name === 'reconcile_multiplayer_room_presence')
  const storageCalls = (step: StepResult) => step.calls.filter((call) => call.startsWith('GET /storage/v1/object/'))
  const mark = (at: string) => ({ key: quickPlaySlot(Date.parse(at)).key, version: 2, competition: quickPlayMarkCompetition('bundesliga') })
  const refusedWithNothingWritten = (step: StepResult, name: string) => {
    expect(step.body, name).toMatchObject({ ok: false, error: 'app-update-required' })
    expect(step.logs[0], name).toMatchObject({ action: 'enter_quick', ok: false, error: 'app-update-required' })
    expect(step.writes, name).toEqual([])
    expect(seatCalls(step), name).toEqual([])
  }

  it('stands on the slot of the rotation: the Bundesliga now, another competition next', () => {
    expect(quickPlaySlot(Date.parse(AT)).competition).toBe('bundesliga')
    expect(nextCompetition).not.toBe('bundesliga')
  })

  describe('opening the lobby of the Bundesliga slot', () => {
    it('with the policy on and the object of E read: born on E, by an app that reads E, which takes the first seat', async () => {
      const code = await chainCode(null)
      const opened = { ...lobby(AT, code, 'quick-e', 0, E, 0), creator_auth_user_id: userId, client_request_id: null }
      const [step] = run({
        now: AT, user, filterTables: true, unique: UNIQUE, storage: eStorage, ...seatIn(opened, AT),
        tables: emptyQueue([policy(true)]),
        inserts: { multiplayer_rooms: { ...opened, players: [] } },
        requests: [enterQuick(readsE)],
      })
      expect(step.body).toMatchObject({ ok: true, session: { roomCode: code, playerId: 'new-seat' }, snapshot: { room: { competition: 'bundesliga', status: 'lobby', catalogAdmission: E } } })
      // One insert: the competition of the slot, the admission of E and the word for the trigger.
      const inserted = insertedRooms(step)
      expect(inserted).toHaveLength(1)
      expect(inserted[0]).toMatchObject({ code, competition: 'bundesliga', visibility: 'public', engine_version: 8 })
      expect(inserted[0].settings).toEqual({ catalogAdmission: E, quickPlay: mark(AT), quickPlayAdmission: { generation: 7, revision: E }, roundSpeed: 'fast' })
      // The object was read before the insert, and the seat is claimed with what the app reads.
      expect(storageCalls(step)).toEqual([eDownload])
      expect(step.calls.indexOf(eDownload)).toBeLessThan(step.calls.indexOf('POST /rest/v1/multiplayer_rooms'))
      expect(claims(step).map((call) => [call.args?.p_room_id, call.args?.p_catalog_revisions])).toEqual([['quick-e', readsE.catalogRevisionCapabilities]])
      expect(step.writes.filter((write) => write.table === 'multiplayer_quick_play_entries').map((write) => write.body))
        .toEqual([{ room_id: 'quick-e', user_id: userId, competition: 'bundesliga', is_patron: false, opened_room: true }])
    })

    it.each(APPS_WITHOUT_E)('with the policy on and the object of E read: an app without E (%s) is asked to update, and nothing is written', (name, app) => {
      const [step] = run({
        now: AT, user, filterTables: true, unique: UNIQUE, storage: eStorage, rpc: queueOpen,
        tables: emptyQueue([policy(true)]),
        requests: [enterQuick({ ...app, clientRequestId: 'my-request-1' })],
      })
      refusedWithNothingWritten(step, name)
      // E was chosen for the lobby first (the object is there); the app only decides who gets in.
      expect(storageCalls(step), name).toEqual([eDownload])
    })

    it('with the policy on and the object of E missing or not the registered one: born on A, for every app', () => {
      const corrupt = join(dir, 'corrupt-e.json')
      writeFileSync(corrupt, JSON.stringify({ engineVersion: 8, pool: 'multi-bundesliga', pools: {} }))
      for (const [state, storage] of [['missing', {}], ['not the registered digest', { [`replay-pools/${eRef.path}`]: corrupt }]] as const) {
        for (const [who, app] of [['the E reader', readsE], ...APPS_WITHOUT_E] as [string, Row][]) {
          const name = `${state}, ${who}`
          const [step] = run({ now: AT, user, filterTables: true, unique: UNIQUE, storage, rpc: queueOpen, tables: emptyQueue([policy(true)]), requests: [enterQuick(app)] })
          const inserted = insertedRooms(step)
          // The fake answers the insert with no row: one insert, and the creation stops there.
          expect(inserted, name).toHaveLength(1)
          expect(inserted[0].settings, name).toEqual({ quickPlay: mark(AT), quickPlayAdmission: { generation: 7, revision: LEGACY_CATALOG_REVISION, reason: 'object-unavailable' }, roundSpeed: 'fast' })
          expect(step.calls.indexOf(eDownload), name).toBeLessThan(step.calls.indexOf('POST /rest/v1/multiplayer_rooms'))
          const [warn] = step.warns.filter((line) => line.includes('[multiplayer-room] catalog-admission fallback'))
          expect(JSON.parse(warn.slice(warn.indexOf('{'))), name).toEqual({ competition: 'bundesliga', queue: true, unavailable: E, path: eRef.path, admitted: LEGACY_CATALOG_REVISION, generation: 7 })
        }
      }
    })

    it('with the policy off: born on A under the generation read, with no read of E, for every app', () => {
      for (const [who, app] of [['the E reader', readsE], ...APPS_WITHOUT_E] as [string, Row][]) {
        const [step] = run({ now: AT, user, filterTables: true, unique: UNIQUE, storage: eStorage, rpc: queueOpen, tables: emptyQueue([policy(false, 4)]), requests: [enterQuick(app)] })
        const inserted = insertedRooms(step)
        expect(inserted, who).toHaveLength(1)
        expect(inserted[0].settings, who).toEqual({ quickPlay: mark(AT), quickPlayAdmission: { generation: 4, revision: LEGACY_CATALOG_REVISION }, roundSpeed: 'fast' })
        expect(storageCalls(step), who).toEqual([])
      }
    })

    it('without a row for the competition, or with a row that could not be read: the insert of before, with no word', () => {
      const none = run({ now: AT, user, filterTables: true, unique: UNIQUE, storage: eStorage, rpc: queueOpen, tables: emptyQueue([]), requests: [enterQuick(readsE)] })[0]
      // The row of another competition is not this one's.
      const other = run({ now: AT, user, filterTables: true, unique: UNIQUE, storage: eStorage, rpc: queueOpen, tables: emptyQueue([policy(true, 7, { competition: 'ligue1' })]), requests: [enterQuick(readsE)] })[0]
      const unread = run({ now: AT, user, filterTables: true, unique: UNIQUE, storage: eStorage, rpc: queueOpen, tables: emptyQueue([policy(true)]), failReads: [POLICY], requests: [enterQuick(readsE)] })[0]
      for (const [name, step] of [['no row', none], ['another competition', other], ['unread', unread]] as const) {
        const inserted = insertedRooms(step)
        expect(inserted, name).toHaveLength(1)
        expect(inserted[0].settings, name).toEqual({ quickPlay: mark(AT), roundSpeed: 'fast' })
        expect(storageCalls(step), name).toEqual([])
      }
      // A failed read leaves evidence; the trigger of the database is what refuses that insert while the policy is on.
      expect(unread.warns.some((line) => line.includes('quick-play catalog policy unreadable'))).toBe(true)
      expect(none.warns.some((line) => line.includes('quick-play catalog policy'))).toBe(false)
    })

    it('with a policy on a revision or digest this function has no manifest for: nothing is opened, and it says why', () => {
      for (const [name, row] of [['another digest', policy(true, 7, { pool_digest: 'f'.repeat(64) })], ['an unknown revision', policy(true, 7, { catalog_revision: 'v8-next' })]] as const) {
        const [step] = run({ now: AT, user, filterTables: true, unique: UNIQUE, storage: eStorage, rpc: queueOpen, tables: emptyQueue([row]), requests: [enterQuick(readsE)] })
        expect(step.body, name).toMatchObject({ ok: false, error: 'quick-play-policy-unavailable' })
        expect(step.writes, name).toEqual([])
        expect(step.errors.some((line) => line.includes('quick-play catalog policy not readable here')), name).toBe(true)
      }
    })

    it('decides again when the policy moves between the decision and the insert, and never opens on another code', async () => {
      const code = await chainCode(null)
      const stale = { status: 400, body: { code: 'MPQ02', message: 'quick-play-admission-stale', details: null, hint: null } }
      // Decided A with the policy off; it was switched on before the insert landed.
      const scenario = (app: Row) => run({
        now: AT, user, filterTables: true, unique: UNIQUE, storage: eStorage, rpc: queueOpen,
        tables: emptyQueue([policy(false, 7)]),
        postQueue: { multiplayer_rooms: [{ ...stale, tables: { [POLICY]: [policy(true, 8)] } }] },
        requests: [enterQuick(app)],
      })[0]
      const reader = scenario(readsE)
      expect(insertedRooms(reader).map((room) => [room.code, (room.settings as Row).catalogAdmission, (room.settings as Row).quickPlayAdmission])).toEqual([
        [code, undefined, { generation: 7, revision: LEGACY_CATALOG_REVISION }],
        [code, E, { generation: 8, revision: E }],
      ])
      expect(reader.warns.some((line) => line.includes('quick-play admission refused'))).toBe(true)
      // An app without E: the second decision asks it to update. The refused insert wrote nothing.
      const old = scenario(readsBCD)
      expect(old.body).toMatchObject({ ok: false, error: 'app-update-required' })
      expect(insertedRooms(old)).toHaveLength(1)
      expect(seatCalls(old)).toEqual([])
      // The policy keeps moving (or the row cannot be read while it is on): a bounded number of tries.
      const required = { status: 400, body: { code: 'MPQ01', message: 'quick-play-admission-required', details: null, hint: null } }
      const [moving] = run({
        now: AT, user, filterTables: true, unique: UNIQUE, storage: eStorage, rpc: queueOpen,
        tables: emptyQueue([]), postQueue: { multiplayer_rooms: [required, required, required, required] }, requests: [enterQuick(readsE)],
      })
      expect(moving.body).toMatchObject({ ok: false, error: 'quick-play-policy-unavailable' })
      expect(insertedRooms(moving).map((room) => room.code)).toEqual([code, code, code])
      const invalid = { status: 400, body: { code: 'MPQ03', message: 'quick-play-admission-invalid', details: null, hint: null } }
      const [refused] = run({
        now: AT, user, filterTables: true, unique: UNIQUE, storage: eStorage, rpc: queueOpen,
        tables: emptyQueue([policy(true)]), postQueue: { multiplayer_rooms: [invalid] }, requests: [enterQuick(readsE)],
      })
      expect(refused.body).toMatchObject({ ok: false, error: 'quick-play-policy-unavailable' })
      expect(insertedRooms(refused)).toHaveLength(1)
    })
  })

  describe('a lobby that exists keeps the catalog it was born with', () => {
    it.each(APPS_WITHOUT_E)('a lobby born on E with people in it: an app without E (%s) takes no seat and opens no other lobby, in its slot and after it', (name, app) => {
      for (const [when, policyRows] of [[AT, [policy(true)]], [NEXT, [policy(true)]], [NEXT, [policy(false, 8)]]] as [string, Row[]][]) {
        const born = lobby(when, 'QBUNDE', 'quick-e', 3, E)
        const [step] = run({ now: when, user, filterTables: true, unique: UNIQUE, storage: eStorage, rpc: queueOpen, tables: { profiles: [profile()], ...roomsAndSeats([born]), [POLICY]: policyRows }, requests: [enterQuick(app)] })
        refusedWithNothingWritten(step, `${name} at ${when}`)
      }
    })

    it('a lobby born on E takes an app that reads E, also after the slot turned and with the policy off', () => {
      for (const [when, policyRows] of [[AT, [policy(true)]], [NEXT, [policy(false, 8)]]] as [string, Row[]][]) {
        const born = lobby(when, 'QBUNDE', 'quick-e', 3, E)
        const [step] = run({ now: when, user, filterTables: true, unique: UNIQUE, ...seatIn(born, when), tables: { profiles: [profile()], ...roomsAndSeats([born]), [POLICY]: policyRows }, requests: [enterQuick(readsE)] })
        expect(step.body, when).toMatchObject({ ok: true, session: { roomCode: 'QBUNDE' }, snapshot: { room: { competition: 'bundesliga', catalogAdmission: E } } })
        expect(claims(step).map((call) => [call.args?.p_room_id, call.args?.p_catalog_revisions]), when).toEqual([['quick-e', readsE.catalogRevisionCapabilities]])
        expect(insertedRooms(step), when).toEqual([])
        // No object is read for a seat: the lobby is what it was born as, whatever Storage has now.
        expect(storageCalls(step), when).toEqual([])
      }
    })

    it.each(APPS_WITHOUT_E)('a lobby born on A stays on A with the policy on: an app without E (%s) sits in it', (name, app) => {
      const born = lobby(AT, 'QBUNDA', 'quick-a', 3, null)
      const [step] = run({ now: AT, user, filterTables: true, unique: UNIQUE, storage: eStorage, ...seatIn(born, AT), tables: { profiles: [profile()], ...roomsAndSeats([born]), [POLICY]: [policy(true)] }, requests: [enterQuick(app)] })
      expect(step.body, name).toMatchObject({ ok: true, session: { roomCode: 'QBUNDA' } })
      expect(((step.body.snapshot as Row).room as Row).catalogAdmission, name).toBeUndefined()
      expect(claims(step).map((call) => call.args?.p_room_id), name).toEqual(['quick-a'])
      expect(insertedRooms(step), name).toEqual([])
      expect(storageCalls(step), name).toEqual([])
    })

    it('a join by code is judged the same way, and the claim of the database has the last word', () => {
      const born = lobby(AT, 'QBUNDE', 'quick-e', 3, E)
      const tables = { profiles: [profile()], ...roomsAndSeats([born]), [POLICY]: [policy(true)] }
      const join = (app: Row) => ({ body: { action: 'join_room', code: 'QBUNDE', clientBuildId: CLIENT_BUILD_ID, ...app }, auth: true })
      const [byCode] = run({ now: AT, user, filterTables: true, rpc: queueOpen, tables, requests: [join(readsBCD)] })
      expect(byCode.body).toMatchObject({ ok: false, error: 'app-update-required' })
      expect(byCode.writes).toEqual([])
      expect(seatCalls(byCode)).toEqual([])
      // The row this function read did not show the admission (an older write dropped it); the claim,
      // under the lock of the room, still refuses, and the queue opens nothing beside that lobby.
      const unseen = { ...born, settings: { ...(born.settings as Row), catalogAdmission: undefined } }
      const [late] = run({
        now: AT, user, filterTables: true, unique: UNIQUE, storage: eStorage,
        rpc: { ...queueOpen, claim_multiplayer_room_seat: { status: 400, body: { code: 'P0001', message: 'app-update-required', details: null, hint: null } }, reconcile_multiplayer_room_presence: { body: { ...unseen, players: undefined } } },
        tables: { profiles: [profile()], ...roomsAndSeats([unseen]), [POLICY]: [policy(true)] },
        requests: [enterQuick(readsBCD)],
      })
      expect(late.body).toMatchObject({ ok: false, error: 'app-update-required' })
      expect(claims(late).map((call) => call.args?.p_room_id)).toEqual(['quick-e'])
      expect(insertedRooms(late)).toEqual([])
    })
  })

  // A lobby is inserted and its first seat is claimed in two steps. In between it has nobody in
  // it, and the slot of the rotation may turn: an app that cannot read it must not take that for an
  // abandoned lobby and open the next one beside it.
  describe('a lobby born on E a moment ago, with no seat taken yet', () => {
    it('holds back an app without E that sees it in the listing, in its slot and after the slot turned', () => {
      for (const when of [AT, NEXT]) {
        const opening = lobby(when, 'QBUNDE', 'quick-e', 0, E)
        expect(Date.parse(when) - Date.parse(String(opening.created_at))).toBeLessThan(QUICK_PLAY_LOBBY_OPENING_MS)
        const [step] = run({ now: when, user, filterTables: true, unique: UNIQUE, storage: eStorage, rpc: queueOpen, tables: { profiles: [profile()], ...roomsAndSeats([opening]), [POLICY]: [policy(true)] }, requests: [enterQuick(readsBCD)] })
        refusedWithNothingWritten(step, when)
      }
    })

    it('holds back an app without E that meets it only when its own insert collides, after the slot turned', async () => {
      const code = await chainCode(null)
      const opening = lobby(NEXT, code, 'quick-e', 0, E)
      const [step] = run({
        now: NEXT, user, filterTables: true, unique: UNIQUE, storage: eStorage, rpc: queueOpen,
        tables: emptyQueue([policy(true)]), racing: roomsAndSeats([opening]),
        requests: [enterQuick(readsBCD)],
      })
      expect(step.body).toMatchObject({ ok: false, error: 'app-update-required' })
      // Its insert, for the competition of its own slot, lost to that lobby: one attempt on that
      // code, no lobby of its own, no code after it, no seat.
      expect(insertedRooms(step).map((room) => [room.code, room.competition])).toEqual([[code, nextCompetition]])
      expect(seatCalls(step)).toEqual([])
      // In the Bundesliga slot it never gets to the insert: E was chosen and the app cannot read it.
      const [inSlot] = run({
        now: AT, user, filterTables: true, unique: UNIQUE, storage: eStorage, rpc: queueOpen,
        tables: emptyQueue([policy(true)]), racing: roomsAndSeats([lobby(AT, code, 'quick-e', 0, E)]),
        requests: [enterQuick(readsBCD)],
      })
      refusedWithNothingWritten(inSlot, 'in the slot')
    })

    it('seats an app that reads E in that same lobby, with no reconciliation before the seat', async () => {
      const code = await chainCode(null)
      const opening = lobby(NEXT, code, 'quick-e', 0, E)
      for (const tables of [{ profiles: [profile()], ...roomsAndSeats([opening]), [POLICY]: [policy(true)] }, emptyQueue([policy(true)])]) {
        const [step] = run({
          now: NEXT, user, filterTables: true, unique: UNIQUE, storage: eStorage, ...seatIn(opening, NEXT),
          tables, racing: tables.multiplayer_rooms.length === 0 ? roomsAndSeats([opening]) : undefined,
          requests: [enterQuick(readsE)],
        })
        expect(step.body).toMatchObject({ ok: true, session: { roomCode: code }, snapshot: { room: { competition: 'bundesliga', catalogAdmission: E } } })
        expect(claims(step).map((call) => call.args?.p_room_id)).toEqual(['quick-e'])
        expect(seatCalls(step)[0]).toBe('claim_multiplayer_room_seat')
      }
    })

    it('past that moment an empty one holds nobody back, unless somebody sat in it since the listing', async () => {
      const abandoned = lobby(NEXT, 'QBUNDE', 'quick-e', 0, E, QUICK_PLAY_LOBBY_OPENING_MS + 1_000)
      const after = await chainCode('QBUNDE')
      const base = { now: NEXT, user, filterTables: true, unique: UNIQUE, storage: eStorage, rpc: queueOpen, requests: [enterQuick(readsBCD)] }
      // Nobody came: the app opens the lobby of its slot on the code after it.
      const [alone] = run({ ...base, tables: { profiles: [profile()], ...roomsAndSeats([abandoned]), [POLICY]: [policy(true)] } })
      expect(insertedRooms(alone).map((room) => [room.code, room.competition])).toEqual([[after, nextCompetition]])
      expect(seatCalls(alone)).toEqual([])
      // Somebody sat in it after the listing was read: the queue is filling that lobby.
      const seat = { id: 'quick-e-seat-1', room_id: 'quick-e', auth_user_id: quickUser(1), is_cpu: false, draft_status: 'joined', slot_number: 1, last_seen_at: NEXT, joined_at: NEXT, display_name: 'Jogador 1' }
      const [filling] = run({ ...base, tables: { profiles: [profile()], multiplayer_rooms: [abandoned], multiplayer_players: [seat], [POLICY]: [policy(true)] } })
      refusedWithNothingWritten(filling, 'somebody sat')
    })
  })

  it('claims a seat as before against a database without 0264 (the migration rolled back), and says so', () => {
    const born = lobby(AT, 'QBUNDA', 'quick-a', 3, null)
    const seat = seatIn(born, AT)
    const [step] = run({
      now: AT, user, filterTables: true, unique: UNIQUE, rpc: seat.rpc, afterRpc: seat.afterRpc,
      rpcQueue: { claim_multiplayer_room_seat: [{ status: 404, body: { code: 'PGRST202', message: 'Could not find the function public.claim_multiplayer_room_seat(...) in the schema cache', details: null, hint: null } }] },
      tables: { profiles: [profile()], ...roomsAndSeats([born]) },
      requests: [enterQuick(readsE)],
    })
    expect(step.body).toMatchObject({ ok: true, session: { roomCode: 'QBUNDA', playerId: 'new-seat' } })
    expect(claims(step).map((call) => 'p_catalog_revisions' in (call.args ?? {}))).toEqual([true, false])
    expect(step.warns.some((line) => line.includes('seat claim without the catalog argument'))).toBe(true)
  })
})

// "Jogar agora" opens one lobby at a time. Opening the next lobby is a read and an insert with no
// lock in between, so entrants that found no lobby at the same moment used to open one lobby each.
// The code of the next lobby now follows from the newest room of the queue
// (_shared/multiplayerQuickPlayLobbyCode.ts): entrants of the same moment insert the same code, the
// unique code of multiplayer_rooms lets one insert in, and the others take a seat in that lobby.
// `racing` is the lobby another entrant inserted after this request read the queue and before its
// own insert; `unique` gives the fake the two unique indexes of multiplayer_rooms (0014, 0018).
describe.skipIf(!denoAvailable)('"Jogar agora" opens one lobby at a time (Deno)', () => {
  // The harness gives the function this SUPABASE_SERVICE_ROLE_KEY, the key of the chain.
  const chainCode = (previous: string | null) => quickPlayLobbyCode('service-role-key', previous)
  const UNIQUE = { multiplayer_rooms: [['code'], ['creator_auth_user_id', 'client_request_id']] }
  // The end of a Brasileirão slot whose next slot is the Champions League's, in season 7.
  const boundary = (() => {
    const first = Math.ceil(Date.parse(SEASON_7_DAY) / QUICK_PLAY_SLOT_MS) * QUICK_PLAY_SLOT_MS
    for (let slot = 0; slot < 2 * QUICK_PLAY_ROTATION.length; slot++) {
      const start = first + slot * QUICK_PLAY_SLOT_MS
      const current = quickPlaySlot(start)
      if (current.competition === 'brasileirao' && current.next === 'champions') return current.endsAt
    }
    throw new Error('no Brasileirão slot before a Champions League one')
  })()
  const iso = (ms: number) => new Date(ms).toISOString()
  const AT = iso(boundary - 10 * 60_000)
  const BEFORE = iso(boundary - 1_000)
  const AFTER = iso(boundary + 1_000)
  const FAR = '2027-06-01T03:00:00.000Z'
  const TIERS: [string, Row][] = [
    ['a free account', lockAccount({})],
    ['a member', lockAccount({ paid: true, paid_until: FAR })],
    ['a Patrono', lockAccount({ paid: true, paid_until: FAR, patron_until: FAR })],
  ]
  // A lobby of the queue as createRoom stores it, opened a few seconds before `at`, with `humans`
  // other accounts in it.
  const lobbyAt = (at: string, competition: QuickPlayCompetition, code: string, id: string, humans: number, extra: Row = {}): Row => {
    const opened = iso(Date.parse(at) - 5_000)
    return {
      id, code, status: 'lobby', visibility: 'public', engine_version: ENGINE_VERSION,
      competition, ...multiplayerCompetitionConfig(competition), capacity: MULTIPLAYER_ROOM_SIZES[competition][0],
      created_at: opened, updated_at: opened, creator_auth_user_id: quickUser(1), client_request_id: `their-request-${id}`,
      settings: { quickPlay: { key: quickPlaySlot(Date.parse(opened)).key, version: 2, competition: quickPlayMarkCompetition(competition) }, roundSpeed: 'fast', ...(humans >= 2 ? { lobbyReadyAt: opened } : {}) },
      players: Array.from({ length: humans }, (_, index) => ({
        id: `${id}-seat-${index + 1}`, room_id: id, auth_user_id: quickUser(index + 1), is_cpu: false,
        draft_status: 'joined', slot_number: index + 1, last_seen_at: opened, joined_at: opened, display_name: `Jogador ${index + 1}`,
      })),
      ...extra,
    }
  }
  // A room of the queue in play: the newest room of the queue, before any lobby of the tests.
  const playing = (at: string): Row => lobbyAt(at, 'worldcup', 'QPLAY1', 'quick-playing', 3, { status: 'live', created_at: iso(Date.parse(at) - 30 * 60_000) })
  // The seat a claim gives the account in `room`: the lowest free one (the lobbies here fill from 1).
  const mySeat = (room: Row, at: string): Row => ({ id: 'new-seat', room_id: room.id, auth_user_id: userId, is_cpu: false, draft_status: 'joined', slot_number: (room.players as Row[]).length + 1, last_seen_at: at, joined_at: at, display_name: 'Craque' })
  const roomsAndSeats = (rooms: Row[]) => ({ multiplayer_rooms: rooms, multiplayer_players: rooms.flatMap((room) => (room.players as Row[]).map((player) => ({ ...player }))) })
  // What the fake needs for a seat taken in `room`: the claim, the presence reconciliation, and the
  // room with the new seat for the reads after the claim.
  const seatIn = (room: Row, at: string, others: Row[] = []) => {
    const withSeat = { ...room, players: [...(room.players as Row[]), mySeat(room, at)] }
    return {
      rpc: { ...queueOpen, claim_multiplayer_room_seat: { body: mySeat(room, at) }, reconcile_multiplayer_room_presence: { body: { ...room, players: undefined } } },
      afterRpc: { claim_multiplayer_room_seat: roomsAndSeats([...others, withSeat]) },
    }
  }
  const entries = (step: StepResult) => step.writes.filter((write) => write.table === 'multiplayer_quick_play_entries').map((write) => write.body)

  it('gives the first lobby of an empty queue a code no request chooses, and the next one the code after it', async () => {
    const first = await chainCode(null)
    const second = await chainCode(first)
    expect(first).toMatch(/^[A-HJ-NP-Z2-9]{6}$/)
    expect(second).toMatch(/^[A-HJ-NP-Z2-9]{6}$/)
    expect(second).not.toBe(first)
    // Another key, other codes: the code of a lobby tells nobody the next one without the key.
    expect(await quickPlayLobbyCode('another-key', null)).not.toBe(first)
    const [step] = run({
      now: AT, user, filterTables: true, unique: UNIQUE, rpc: queueOpen,
      tables: { profiles: [profile()], multiplayer_rooms: [], multiplayer_players: [] },
      requests: [enterQuick({ code: 'FORGED', clientRequestId: 'my-request-1' })],
    })
    // The fake answers the insert with no row: the creation stops right after it.
    expect(insertedRooms(step).map((room) => room.code)).toEqual([first])
    const [after] = run({
      now: AT, user, filterTables: true, unique: UNIQUE, rpc: queueOpen,
      tables: { profiles: [profile()], ...roomsAndSeats([lobbyAt(AT, 'brasileirao', first, 'quick-first', 18)]) },
      requests: [enterQuick()],
    })
    // That lobby takes no account without Patrono any more: the next lobby has the code after it.
    expect(insertedRooms(after).map((room) => room.code)).toEqual([second])
  })

  it.each(TIERS)('seats %s that found the queue empty in the lobby another entrant opened at that moment', async (_who, account) => {
    const code = await chainCode(null)
    const theirs = lobbyAt(AT, 'brasileirao', code, 'quick-first', 1)
    const [step] = run({
      now: AT, user, filterTables: true, unique: UNIQUE, ...seatIn(theirs, AT),
      tables: { profiles: [account], multiplayer_rooms: [], multiplayer_players: [] },
      racing: roomsAndSeats([theirs]),
      requests: [enterQuick({ clientRequestId: 'my-request-1' })],
    })
    expect(step.body).toMatchObject({ ok: true, session: { roomCode: code, playerId: 'new-seat' }, snapshot: { room: { competition: 'brasileirao' } } })
    // One insert, the one the unique code refused; the seat is in the other entrant's lobby.
    expect(insertedRooms(step).map((room) => room.code)).toEqual([code])
    expect(claimedRoom(step)).toEqual(['quick-first'])
    expect(entries(step)).toEqual([{ room_id: 'quick-first', user_id: userId, competition: 'brasileirao', is_patron: account.patron_until === FAR, opened_room: false }])
  })

  // The slot of the rotation turns between the two reads: each entrant would open a different
  // competition. The code does not depend on the slot, so they still open one lobby, and it plays the
  // competition of the one that opened it.
  it('opens one lobby when two entrants read the queue on both sides of a turn of the rotation', async () => {
    expect(quickPlaySlot(Date.parse(BEFORE)).competition).toBe('brasileirao')
    expect(quickPlaySlot(Date.parse(AFTER)).competition).toBe('champions')
    const newest = playing(BEFORE)
    const code = await chainCode('QPLAY1')
    // The entrant before the turn, alone: it inserts that code, for the Brasileirão.
    const [first] = run({
      now: BEFORE, user, filterTables: true, unique: UNIQUE, rpc: queueOpen,
      tables: { profiles: [profile()], ...roomsAndSeats([newest]) },
      requests: [enterQuick()],
    })
    expect(insertedRooms(first)).toEqual([expect.objectContaining({ code, competition: 'brasileirao' })])
    // The entrant after the turn read the same queue, and its insert comes second.
    const theirs = lobbyAt(AFTER, 'brasileirao', code, 'quick-first', 1)
    const [second] = run({
      now: AFTER, user, filterTables: true, unique: UNIQUE, ...seatIn(theirs, AFTER, [newest]),
      tables: { profiles: [profile()], ...roomsAndSeats([newest]) },
      racing: roomsAndSeats([theirs]),
      requests: [enterQuick()],
    })
    expect(insertedRooms(second)).toEqual([expect.objectContaining({ code, competition: 'champions' })])
    expect(second.body).toMatchObject({ ok: true, session: { roomCode: code }, snapshot: { room: { competition: 'brasileirao', capacity: 20 } } })
    expect(claimedRoom(second)).toEqual(['quick-first'])
    // The lobby keeps the competition it opened with: no write to it.
    expect(second.writes.filter((write) => write.table === 'multiplayer_rooms' && write.method === 'PATCH')).toEqual([])
  })

  it('opens the lobby after a full one, and two entrants of that moment share it', async () => {
    const full = lobbyAt(AT, 'brasileirao', 'QFULL1', 'quick-full', 20 - QUICK_PLAY_PATRON_SEATS)
    const code = await chainCode('QFULL1')
    const next = { ...lobbyAt(AT, 'brasileirao', code, 'quick-next', 0), creator_auth_user_id: userId, client_request_id: null }
    // The first entrant without Patrono opens it, and sits in it.
    const [opener] = run({
      now: AT, user, filterTables: true, unique: UNIQUE, ...seatIn(next, AT, [full]),
      tables: { profiles: [profile()], ...roomsAndSeats([full]) },
      inserts: { multiplayer_rooms: { ...next, players: [] } },
      requests: [enterQuick()],
    })
    expect(opener.body).toMatchObject({ ok: true, session: { roomCode: code } })
    expect(insertedRooms(opener).map((room) => room.code)).toEqual([code])
    expect(claimedRoom(opener)).toEqual(['quick-next'])
    expect(entries(opener)).toEqual([{ room_id: 'quick-next', user_id: userId, competition: 'brasileirao', is_patron: false, opened_room: true }])
    // The second one of that moment finds that code taken, and sits in the same lobby.
    const theirs = lobbyAt(AT, 'brasileirao', code, 'quick-next', 1)
    const [second] = run({
      now: AT, user, filterTables: true, unique: UNIQUE, ...seatIn(theirs, AT, [full]),
      tables: { profiles: [profile()], ...roomsAndSeats([full]) },
      racing: roomsAndSeats([theirs]),
      requests: [enterQuick()],
    })
    expect(second.body).toMatchObject({ ok: true, session: { roomCode: code } })
    expect(insertedRooms(second).map((room) => room.code)).toEqual([code])
    expect(claimedRoom(second)).toEqual(['quick-next'])
    // A Patrono still takes a held seat of the full one.
    const [patron] = run({
      now: AT, user, filterTables: true, unique: UNIQUE, ...seatIn(full, AT),
      tables: { profiles: [patronProfile()], ...roomsAndSeats([full]) },
      requests: [enterQuick()],
    })
    expect(claimedRoom(patron)).toEqual(['quick-full'])
    expect(insertedRooms(patron)).toEqual([])
  })

  // Entrants of one moment all read the same count, and all of them claim. The claim is one at a
  // time and gives the lowest free seat of the lobby (0075), so the seat an entrant gets says what
  // the lobby held at that moment: the function gives back a seat held for a Patrono.
  describe('when entrants of one moment claim more seats than a lobby has for them', () => {
    // The lobby as this entrant read it (10 of 20), and as its claim found it: the others of that
    // moment sat in seats 11 to 18, so the claim gives seat 19, the first one held for a Patrono.
    const read = lobbyAt(AT, 'brasileirao', 'QFILL1', 'quick-filling', 10)
    const filled = lobbyAt(AT, 'brasileirao', 'QFILL1', 'quick-filling', 20 - QUICK_PLAY_PATRON_SEATS)
    const held = mySeat(filled, AT)
    const withHeld = { ...filled, players: [...(filled.players as Row[]), held] }
    const withLeft = { ...filled, players: [...(filled.players as Row[]), { ...held, draft_status: 'left' }] }
    const rowOf = (room: Row) => ({ ...room, players: undefined })
    const claimHeld = { body: held, tables: roomsAndSeats([withHeld]) }
    // The first presence reconciliation of each run is the leave (a join of a lobby seen a moment
    // ago runs none before its claim).
    const leaveTaken = { body: rowOf(filled), tables: roomsAndSeats([withLeft]) }
    const leaves = (step: StepResult) => step.rpcCalls
      .filter((call) => call.name === 'reconcile_multiplayer_room_presence' && call.args?.p_leave_player_id != null)
      .map((call) => [call.args?.p_room_id, call.args?.p_leave_player_id])
    const joinByCode = { body: { action: 'join_room', code: 'QFILL1', clientBuildId: CLIENT_BUILD_ID }, auth: true }

    it('reads seat 19 of 20 as a held seat', () => {
      expect(held.slot_number).toBe(20 - QUICK_PLAY_PATRON_SEATS + 1)
      expect((read.players as Row[]).length).toBeLessThan(20 - QUICK_PLAY_PATRON_SEATS)
    })

    it.each(TIERS.slice(0, 2))('gives the held seat of %s back and seats it in the lobby after that one', async (_who, account) => {
      const code = await chainCode('QFILL1')
      const next = { ...lobbyAt(AT, 'brasileirao', code, 'quick-next', 0), creator_auth_user_id: userId, client_request_id: null }
      const seat = seatIn(next, AT, [withLeft])
      const [step] = run({
        now: AT, user, filterTables: true, unique: UNIQUE, rpc: seat.rpc,
        rpcQueue: {
          claim_multiplayer_room_seat: [claimHeld, { body: seat.rpc.claim_multiplayer_room_seat.body, tables: seat.afterRpc.claim_multiplayer_room_seat }],
          reconcile_multiplayer_room_presence: [leaveTaken],
        },
        tables: { profiles: [account], ...roomsAndSeats([read]) },
        inserts: { multiplayer_rooms: { ...next, players: [] } },
        requests: [enterQuick()],
      })
      expect(leaves(step)).toEqual([['quick-filling', 'new-seat']])
      expect(step.rpcCalls.filter((call) => /^(claim|reconcile)_/.test(call.name)).slice(0, 2).map((call) => call.name)).toEqual(['claim_multiplayer_room_seat', 'reconcile_multiplayer_room_presence'])
      // One lobby opened, the one after the lobby that filled, and the account sits in it alone.
      expect(step.body).toMatchObject({ ok: true, session: { roomCode: code } })
      expect(insertedRooms(step).map((room) => room.code)).toEqual([code])
      expect(claimedRoom(step)).toEqual(['quick-filling', 'quick-next'])
      // No entry of the queue for the lobby whose seat went back.
      expect(entries(step)).toEqual([{ room_id: 'quick-next', user_id: userId, competition: 'brasileirao', is_patron: false, opened_room: true }])
      expect(step.warns.some((line) => line.includes('quick-play held seat returned') && line.includes('"slot":19'))).toBe(true)
    })

    it('leaves a Patrono in the held seat', () => {
      const [step] = run({
        now: AT, user, filterTables: true, unique: UNIQUE,
        rpc: { ...queueOpen, claim_multiplayer_room_seat: { body: held }, reconcile_multiplayer_room_presence: { body: rowOf(read) } },
        afterRpc: { claim_multiplayer_room_seat: roomsAndSeats([withHeld]) },
        tables: { profiles: [TIERS[2][1]], ...roomsAndSeats([read]) },
        requests: [enterQuick()],
      })
      expect(leaves(step)).toEqual([])
      expect(step.body).toMatchObject({ ok: true, session: { roomCode: 'QFILL1', playerId: 'new-seat' } })
      expect(insertedRooms(step)).toEqual([])
      expect(entries(step)).toEqual([{ room_id: 'quick-filling', user_id: userId, competition: 'brasileirao', is_patron: true, opened_room: false }])
    })

    it('answers a join by code with a full room, and the seat goes back', () => {
      const [step] = run({
        now: AT, user, filterTables: true, unique: UNIQUE,
        rpc: { ...queueOpen, claim_multiplayer_room_seat: { body: held }, reconcile_multiplayer_room_presence: { body: rowOf(filled) } },
        rpcQueue: { claim_multiplayer_room_seat: [claimHeld], reconcile_multiplayer_room_presence: [leaveTaken] },
        tables: { profiles: [profile()], ...roomsAndSeats([read]) },
        requests: [joinByCode],
      })
      expect(step.body).toMatchObject({ ok: false, error: 'room-full' })
      expect(leaves(step)).toEqual([['quick-filling', 'new-seat']])
      expect(step.writes).toEqual([])
    })

    it('leaves a seat of a custom room alone, whatever its number', () => {
      const custom = (room: Row) => ({ ...room, settings: { roundSpeed: 'fast' } })
      const [step] = run({
        now: AT, user, filterTables: true, unique: UNIQUE,
        rpc: { ...queueOpen, claim_multiplayer_room_seat: { body: held }, reconcile_multiplayer_room_presence: { body: rowOf(custom(read)) } },
        afterRpc: { claim_multiplayer_room_seat: roomsAndSeats([custom(withHeld)]) },
        tables: { profiles: [profile()], ...roomsAndSeats([custom(read)]) },
        requests: [joinByCode],
      })
      expect(step.body).toMatchObject({ ok: true, session: { roomCode: 'QFILL1', playerId: 'new-seat' } })
      expect(leaves(step)).toEqual([])
    })

    // The room started between the claim and the leave: the leave of a lobby does nothing then, and
    // the account plays in the seat it got. So does it when the leave fails.
    it.each([
      ['the room started before the leave', { body: { ...rowOf(filled), status: 'drafting' } }, '"reason":"room-started"'],
      ['the leave fails', { status: 500, body: { message: 'boom' } }, '"reason":"boom"'],
    ])('keeps the seat, and says so, when %s', (_case, leave, reason) => {
      const [step] = run({
        now: AT, user, filterTables: true, unique: UNIQUE,
        rpc: { ...queueOpen, claim_multiplayer_room_seat: { body: held }, reconcile_multiplayer_room_presence: { body: rowOf(filled) } },
        rpcQueue: { claim_multiplayer_room_seat: [claimHeld], reconcile_multiplayer_room_presence: [leave] },
        tables: { profiles: [profile()], ...roomsAndSeats([read]) },
        requests: [joinByCode],
      })
      expect(leaves(step)).toEqual([['quick-filling', 'new-seat']])
      expect(step.body).toMatchObject({ ok: true, session: { roomCode: 'QFILL1', playerId: 'new-seat' } })
      expect([...step.warns, ...step.errors].some((line) => line.includes('quick-play held seat kept') && line.includes(reason))).toBe(true)
    })

    // The entrants that lost the insert of a lobby can take their seats before the one that opened it.
    it('sends the entrant that opened a lobby to the one after it when the others took its seats first', async () => {
      const first = await chainCode(null)
      const second = await chainCode(first)
      const mine = { ...lobbyAt(AT, 'brasileirao', first, 'quick-mine', 0), creator_auth_user_id: userId, client_request_id: 'my-request-1' }
      const taken = { ...mine, players: lobbyAt(AT, 'brasileirao', first, 'quick-mine', 20 - QUICK_PLAY_PATRON_SEATS).players as Row[] }
      const late = mySeat(taken, AT)
      const [step] = run({
        now: AT, user, filterTables: true, unique: UNIQUE,
        rpc: { ...queueOpen, claim_multiplayer_room_seat: { body: { ...late, slot_number: 1 } }, reconcile_multiplayer_room_presence: { body: rowOf(taken) } },
        rpcQueue: {
          claim_multiplayer_room_seat: [{ body: late, tables: roomsAndSeats([{ ...taken, players: [...taken.players, late] }]) }],
          reconcile_multiplayer_room_presence: [{ body: rowOf(taken), tables: roomsAndSeats([{ ...taken, players: [...taken.players, { ...late, draft_status: 'left' }] }]) }],
        },
        tables: { profiles: [profile()], multiplayer_rooms: [], multiplayer_players: [] },
        // The fake answers every insert with this row, the second one too: what the function asked
        // for is in the POSTs.
        inserts: { multiplayer_rooms: { ...mine, players: [] } },
        requests: [enterQuick({ clientRequestId: 'my-request-1' })],
      })
      expect(leaves(step)).toEqual([['quick-mine', 'new-seat']])
      // The lobby it opened, then the one after it, without the request id that names the first.
      expect(insertedRooms(step).map((room) => [room.code, room.client_request_id])).toEqual([[first, 'my-request-1'], [second, null]])
      expect(step.body).toMatchObject({ ok: true })
    })
  })

  // The entrant that opens a lobby takes its seat right after the insert. An entrant that lost the
  // insert can read that lobby in between, with nobody in it yet: a presence reconciliation at that
  // read closes an empty lobby, under the one that opened it, and the whole burst moves one lobby on.
  describe('with a lobby another entrant opened a moment ago, nobody in it yet', () => {
    const seatCalls = (step: StepResult) => step.rpcCalls.map((call) => call.name).filter((name) => name === 'claim_multiplayer_room_seat' || name === 'reconcile_multiplayer_room_presence')

    it('takes its seat without a reconciliation before it', async () => {
      const code = await chainCode(null)
      const theirs = lobbyAt(AT, 'brasileirao', code, 'quick-first', 0)
      expect(Date.parse(AT) - Date.parse(String(theirs.created_at))).toBeLessThan(QUICK_PLAY_LOBBY_OPENING_MS)
      const [step] = run({
        now: AT, user, filterTables: true, unique: UNIQUE, ...seatIn(theirs, AT),
        tables: { profiles: [profile()], multiplayer_rooms: [], multiplayer_players: [] },
        racing: roomsAndSeats([theirs]),
        requests: [enterQuick({ clientRequestId: 'my-request-1' })],
      })
      expect(step.body).toMatchObject({ ok: true, session: { roomCode: code, playerId: 'new-seat' } })
      expect(claimedRoom(step)).toEqual(['quick-first'])
      expect(seatCalls(step)[0]).toBe('claim_multiplayer_room_seat')
    })

    it('reconciles a lobby of that moment as before once somebody sits in it', async () => {
      const code = await chainCode(null)
      // Two entrants sat a moment ago and the lobby timer is not set yet: the join sets it.
      const seated = lobbyAt(AT, 'brasileirao', code, 'quick-first', 2)
      const theirs = { ...seated, settings: { ...(seated.settings as Row), lobbyReadyAt: undefined } }
      const [step] = run({
        now: AT, user, filterTables: true, unique: UNIQUE, ...seatIn(theirs, AT),
        tables: { profiles: [profile()], multiplayer_rooms: [], multiplayer_players: [] },
        racing: roomsAndSeats([theirs]),
        requests: [enterQuick({ clientRequestId: 'my-request-1' })],
      })
      expect(step.body).toMatchObject({ ok: true, session: { roomCode: code, playerId: 'new-seat' } })
      expect(seatCalls(step).slice(0, 2)).toEqual(['reconcile_multiplayer_room_presence', 'claim_multiplayer_room_seat'])
    })

    it('still closes a lobby that stayed empty past that moment, and opens the one after it', async () => {
      const code = await chainCode(null)
      const stale = lobbyAt(AT, 'brasileirao', code, 'quick-first', 0, { created_at: iso(Date.parse(AT) - QUICK_PLAY_LOBBY_OPENING_MS) })
      const closed = { ...stale, status: 'finished' }
      const [step] = run({
        now: AT, user, filterTables: true, unique: UNIQUE,
        rpc: { ...queueOpen, reconcile_multiplayer_room_presence: { body: { ...closed, players: undefined } } },
        afterRpc: { reconcile_multiplayer_room_presence: roomsAndSeats([closed]) },
        tables: { profiles: [profile()], multiplayer_rooms: [], multiplayer_players: [] },
        racing: roomsAndSeats([stale]),
        requests: [enterQuick({ clientRequestId: 'my-request-1' })],
      })
      expect(seatCalls(step)[0]).toBe('reconcile_multiplayer_room_presence')
      expect(claimedRoom(step)).toEqual([])
      expect(insertedRooms(step).map((room) => room.code)).toEqual([code, await chainCode(code)])
    })
  })

  // A request the app sends again after an answer it never got (same clientRequestId).
  it('gives a request sent again the lobby its first attempt opened, never a second empty one', async () => {
    const code = await chainCode(null)
    const mine = { ...lobbyAt(AT, 'brasileirao', code, 'quick-mine', 0), creator_auth_user_id: userId, client_request_id: 'my-request-1' }
    // The first attempt is still on its way: its insert lands first.
    const [racing] = run({
      now: AT, user, filterTables: true, unique: UNIQUE, ...seatIn(mine, AT),
      tables: { profiles: [profile()], multiplayer_rooms: [], multiplayer_players: [] },
      racing: roomsAndSeats([mine]),
      requests: [enterQuick({ clientRequestId: 'my-request-1' })],
    })
    expect(racing.body).toMatchObject({ ok: true, session: { roomCode: code } })
    expect(insertedRooms(racing).map((room) => room.code)).toEqual([code])
    expect(claimedRoom(racing)).toEqual(['quick-mine'])
    // The first attempt ended after its insert, before the seat: the lobby is there, empty.
    const [after] = run({
      now: AT, user, filterTables: true, unique: UNIQUE, ...seatIn(mine, AT),
      tables: { profiles: [profile()], ...roomsAndSeats([mine]) },
      requests: [enterQuick({ clientRequestId: 'my-request-1' })],
    })
    expect(after.body).toMatchObject({ ok: true, session: { roomCode: code } })
    expect(insertedRooms(after)).toEqual([])
    expect(claimedRoom(after)).toEqual(['quick-mine'])
    // Two taps of the same account (two requests): the second sits where the first one sat.
    const tapped = lobbyAt(AT, 'brasileirao', code, 'quick-mine', 0, { creator_auth_user_id: userId, client_request_id: 'my-request-0' })
    tapped.players = [{ ...mySeat(tapped, AT), id: 'my-first-seat' }]
    const [tap] = run({
      now: AT, user, filterTables: true, unique: UNIQUE, ...seatIn(tapped, AT),
      tables: { profiles: [profile()], multiplayer_rooms: [], multiplayer_players: [] },
      racing: roomsAndSeats([tapped]),
      requests: [enterQuick({ clientRequestId: 'my-request-1' })],
    })
    expect(tap.body).toMatchObject({ ok: true, session: { roomCode: code } })
    expect(insertedRooms(tap).map((room) => room.code)).toEqual([code])
    expect(claimedRoom(tap)).toEqual(['quick-mine'])
  })

  // A lobby with nobody in it closes at the first presence reconciliation. The join of another
  // entrant can run one between the insert of a lobby and the seat of the one who opened it.
  it('follows the chain when the lobby it just opened closes before its seat, and sits in the next one', async () => {
    const code = await chainCode(null)
    const next = await chainCode(code)
    const closed = { ...lobbyAt(AT, 'brasileirao', code, 'quick-closed', 0), status: 'finished', creator_auth_user_id: userId, client_request_id: 'my-request-1' }
    const theirs = lobbyAt(AT, 'brasileirao', next, 'quick-next', 1)
    const seat = seatIn(theirs, AT)
    const [step] = run({
      now: AT, user, filterTables: true, unique: UNIQUE,
      rpc: seat.rpc,
      rpcQueue: {
        claim_multiplayer_room_seat: [
          // What the other entrant's join did meanwhile: the lobby closed, and it opened the next one.
          { status: 400, body: { code: 'P0001', message: 'room-already-started' }, tables: roomsAndSeats([closed, theirs]) },
          { body: seat.rpc.claim_multiplayer_room_seat.body, tables: seat.afterRpc.claim_multiplayer_room_seat },
        ],
      },
      tables: { profiles: [profile()], multiplayer_rooms: [], multiplayer_players: [] },
      inserts: { multiplayer_rooms: { ...closed, status: 'lobby', players: [] } },
      requests: [enterQuick({ clientRequestId: 'my-request-1' })],
    })
    expect(step.body).toMatchObject({ ok: true, session: { roomCode: next } })
    expect(insertedRooms(step).map((room) => room.code)).toEqual([code])
    expect(claimedRoom(step)).toEqual(['quick-closed', 'quick-next'])
  })

  it('opens a lobby for a request sent again after the lobby of its first attempt closed empty', async () => {
    // The first attempt opened its lobby and lost the answer before the seat; nobody was in it, so it
    // closed. The same request comes again: no seat there, and no error either.
    const orphan = { ...lobbyAt(AT, 'brasileirao', 'QORPH1', 'quick-orphan', 0), status: 'finished', creator_auth_user_id: userId, client_request_id: 'my-request-1' }
    const code = await chainCode('QORPH1')
    const opened = { ...lobbyAt(AT, 'brasileirao', code, 'quick-new', 0), creator_auth_user_id: userId, client_request_id: null }
    const seat = seatIn(opened, AT, [orphan])
    const [step] = run({
      now: AT, user, filterTables: true, unique: UNIQUE,
      rpc: seat.rpc,
      rpcQueue: {
        claim_multiplayer_room_seat: [
          { status: 400, body: { code: 'P0001', message: 'room-already-started' } },
          { body: seat.rpc.claim_multiplayer_room_seat.body, tables: seat.afterRpc.claim_multiplayer_room_seat },
        ],
      },
      tables: { profiles: [profile()], ...roomsAndSeats([orphan]) },
      inserts: { multiplayer_rooms: { ...opened, players: [] } },
      requests: [enterQuick({ clientRequestId: 'my-request-1' })],
    })
    expect(step.body).toMatchObject({ ok: true, session: { roomCode: code } })
    // One lobby: the next code of the chain, opened without the request id of the closed one.
    expect(insertedRooms(step)).toEqual([expect.objectContaining({ code, client_request_id: null })])
    expect(claimedRoom(step)).toEqual(['quick-orphan', 'quick-new'])
  })

  it('never seats an entrant in a room of another kind that holds a code of the chain', async () => {
    const newest = playing(AT)
    const taken = await chainCode('QPLAY1')
    const custom = { ...lobbyAt(AT, 'brasileirao', taken, 'custom-room', 2), visibility: 'private', settings: {} }
    const [step] = run({
      now: AT, user, filterTables: true, unique: UNIQUE, rpc: queueOpen,
      tables: { profiles: [profile()], ...roomsAndSeats([newest, custom]) },
      requests: [enterQuick()],
    })
    expect(claimedRoom(step)).toEqual([])
    expect(insertedRooms(step).map((room) => room.code)).toEqual([await chainCode(taken)])
  })

  it(`opens a lobby with a random code, and says so, past ${QUICK_PLAY_LOBBY_CHAIN_STEPS} lobbies of one moment that take nobody`, async () => {
    const newest = playing(AT)
    const chain: Row[] = []
    let previous = 'QPLAY1'
    for (let index = 0; index < QUICK_PLAY_LOBBY_CHAIN_STEPS; index++) {
      previous = await chainCode(previous)
      chain.push(lobbyAt(AT, 'brasileirao', previous, `quick-chain-${index}`, 2, { status: 'drafting', created_at: iso(Date.parse(AT) - 40 * 60_000) }))
    }
    const [step] = run({
      now: AT, user, filterTables: true, unique: UNIQUE, rpc: queueOpen,
      tables: { profiles: [profile()], ...roomsAndSeats([newest, ...chain]) },
      requests: [enterQuick()],
    })
    const codes = insertedRooms(step).map((room) => String(room.code))
    expect(codes.length).toBeGreaterThan(0)
    for (const code of codes) expect([...chain.map((room) => room.code), await chainCode(previous)]).not.toContain(code)
    expect(step.warns.some((line) => line.includes('quick-play lobby chain exhausted'))).toBe(true)
  })

  // A store app plays only the leagues its binary declares (_shared/competitionLaunch.ts): iOS 1.0.2
  // has none of the leagues of engine v8. It takes a seat in a lobby it can play when the fullest one
  // is not, and it never opens a lobby beside one it cannot play: then it is asked to update.
  describe('with an app that does not declare the league of a lobby', () => {
    const old = { clientPlatform: 'ios', clientStoreVersion: '1.0.2' }
    const bundesliga = lobbyAt(AT, 'bundesliga', 'QBUND1', 'quick-bundesliga', 5)
    const brasileirao = lobbyAt(AT, 'brasileirao', 'QBRAS1', 'quick-brasileirao', 2, { created_at: iso(Date.parse(AT) - 60_000) })

    it('takes a seat in a lobby it can play when the fullest one is not', () => {
      expect(quickPlaySlot(Date.parse(AT)).competition).toBe('brasileirao')
      const [step] = run({
        now: AT, user, filterTables: true, unique: UNIQUE, ...seatIn(brasileirao, AT, [bundesliga]),
        tables: { profiles: [profile()], ...roomsAndSeats([bundesliga, brasileirao]) },
        requests: [enterQuick(old)],
      })
      expect(step.body).toMatchObject({ ok: true, session: { roomCode: 'QBRAS1' }, snapshot: { room: { competition: 'brasileirao' } } })
      expect(claimedRoom(step)).toEqual(['quick-brasileirao'])
      expect(insertedRooms(step)).toEqual([])
      // The website goes to the fullest one, as before.
      const [web] = run({
        now: AT, user, filterTables: true, unique: UNIQUE, ...seatIn(bundesliga, AT, [brasileirao]),
        tables: { profiles: [profile()], ...roomsAndSeats([bundesliga, brasileirao]) },
        requests: [enterQuick({ clientPlatform: 'web' })],
      })
      expect(claimedRoom(web)).toEqual(['quick-bundesliga'])
    })

    it('is asked to update, with nothing written, when the only forming lobby is one it cannot play', () => {
      const [step] = run({
        now: AT, user, filterTables: true, unique: UNIQUE, rpc: queueOpen,
        tables: { profiles: [profile()], ...roomsAndSeats([bundesliga]) },
        requests: [enterQuick(old)],
      })
      expect(step.body).toMatchObject({ ok: false, error: 'app-update-required' })
      expect(step.logs[0]).toMatchObject({ action: 'enter_quick', ok: false, error: 'app-update-required' })
      expect(step.writes).toEqual([])
      expect(claimedRoom(step)).toEqual([])
    })

    it('is asked to update when the lobby another entrant opened at that moment is one it cannot play', async () => {
      // The other entrant read the Bundesliga's slot; this app reads the next one, which it can play.
      const at = (() => {
        for (let slot = 0; slot < QUICK_PLAY_ROTATION.length; slot++) {
          const start = Math.ceil(Date.parse(SEASON_7_DAY) / QUICK_PLAY_SLOT_MS) * QUICK_PLAY_SLOT_MS + slot * QUICK_PLAY_SLOT_MS
          if (quickPlaySlot(start).competition === 'bundesliga') return start + QUICK_PLAY_SLOT_MS + 1_000
        }
        throw new Error('no Bundesliga slot')
      })()
      expect(quickPlaySlot(at).competition).toBe('brasileirao_knockout')
      const code = await chainCode(null)
      const theirs = lobbyAt(iso(at), 'bundesliga', code, 'quick-first', 1)
      const [step] = run({
        now: iso(at), user, filterTables: true, unique: UNIQUE, rpc: queueOpen,
        tables: { profiles: [profile()], multiplayer_rooms: [], multiplayer_players: [] },
        racing: roomsAndSeats([theirs]),
        requests: [enterQuick(old)],
      })
      expect(step.body).toMatchObject({ ok: false, error: 'app-update-required' })
      // Its insert lost to the other one; it opens no other lobby and takes no seat.
      expect(insertedRooms(step).map((room) => room.code)).toEqual([code])
      expect(claimedRoom(step)).toEqual([])
    })
  })
})
