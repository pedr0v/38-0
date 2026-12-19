import { Buffer } from 'node:buffer'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { build } from 'vite'
import { computeEngineFingerprint } from '../scripts/engineFingerprint.mjs'
import { ENGINE_FINGERPRINT } from '../src/engine/engineFingerprint.generated'
import { eligibleSlotsFor, isDraftDone, pickPlayer, potPicksFor, rerollBudget, splitPots, startDraft, POT_PICKS } from '../src/engine/draft'
import { FORMATIONS } from '../src/engine/formations'
import { mulberry32, shuffle } from '../src/engine/rng'
import { createSeason, playLeagueRound } from '../src/engine/season'
import { combineMods, formationMods, isCupMode, STYLE_MODS } from '../src/engine/sim'
import { ratingsFromXI, squadOpponent } from '../src/engine/team'
import type { League, Squad } from '../src/data/types'
import {
  dailyDuelDayIndexForDate,
  dailyDuelExtraDayIndexForDate,
  dailyDuelPlanForDay,
  dailyExtraDuelPlanForDay,
  resolveDailyDuel,
  resolveDailyExtraDuel,
  type DailyDuel,
  type DailyDuelPlan,
} from '../src/data/dailyDuels'
import {
  dailyChallengeFor,
  dailyExtraChallengeFor,
  type DailyChallenge,
  type DailyGroup,
} from '../src/engine/daily'
import { POOLS } from './harness'
import { ENGINE_VERSION } from '../src/engine/engineVersion'
import { deriveMultiplayerDraftSeed, type MultiplayerDraftTraceOp, type MultiplayerPlayer, type MultiplayerRoom } from '../src/multiplayer'
import type { verifyMultiplayerDraftTrace } from '../supabase/functions/_shared/engineBundle.entry'

const REBUILD_AND_REDEPLOY = [
  'Fix: run `npm run build:engine-bundle`, then redeploy the engineBundle-consuming functions:',
  'daily-challenge-submit, leaderboard-verify, multiplayer-room, email-automation.',
].join(' ')

const STALE_BUNDLE_MESSAGE = [
  'The committed engine bundle is stale relative to the Daily Duel source.',
  REBUILD_AND_REDEPLOY,
].join(' ')

const REPO_ROOT = resolve(import.meta.dirname, '..')
const BUNDLE_ENTRY = 'supabase/functions/_shared/engineBundle.entry.ts'
const COMMITTED_BUNDLE = 'supabase/functions/_shared/engineBundle.mjs'

// Same options as scripts/build-engine-bundle.mjs. Kept here rather than imported because the
// point of the byte-identity check is to rebuild independently and compare.
async function buildBundleInto(outDir: string) {
  const result = await build({
    root: REPO_ROOT,
    configFile: false,
    publicDir: false,
    logLevel: 'error',
    build: {
      ssr: resolve(REPO_ROOT, BUNDLE_ENTRY),
      outDir,
      emptyOutDir: false,
      minify: false,
      sourcemap: false,
      target: 'es2022',
      rollupOptions: { output: { entryFileNames: 'engineBundle.mjs', format: 'es', codeSplitting: false } },
    },
  })
  if (!Array.isArray(result) && !('output' in result)) throw new Error('engine bundle build started a watcher')
  const outputs = Array.isArray(result) ? result[0].output : result.output
  const chunk = outputs.find((entry) => entry.type === 'chunk')
  if (!chunk) throw new Error('engine bundle build produced no chunk')
  return { moduleIds: chunk.moduleIds ?? [] }
}

// The engine surface the parity run drives. Typed from the source's own signatures, so a change to
// any of them is a compile-time prompt to revisit this test rather than a silent mismatch.
interface ParityEngine {
  mulberry32: typeof mulberry32
  shuffle: typeof shuffle
  startDraft: typeof startDraft
  isDraftDone: typeof isDraftDone
  eligibleSlotsFor: typeof eligibleSlotsFor
  pickPlayer: typeof pickPlayer
  splitPots: typeof splitPots
  squadOpponent: typeof squadOpponent
  ratingsFromXI: typeof ratingsFromXI
  combineMods: typeof combineMods
  formationMods: typeof formationMods
  createSeason: typeof createSeason
  playLeagueRound: typeof playLeagueRound
  STYLE_MODS: typeof STYLE_MODS
  FORMATIONS: typeof FORMATIONS
  POT_PICKS: typeof POT_PICKS
}

const SOURCE_ENGINE: ParityEngine = {
  mulberry32,
  shuffle,
  startDraft,
  isDraftDone,
  eligibleSlotsFor,
  pickPlayer,
  splitPots,
  squadOpponent,
  ratingsFromXI,
  combineMods,
  formationMods,
  createSeason,
  playLeagueRound,
  STYLE_MODS,
  FORMATIONS,
  POT_PICKS,
}

const PARITY_BINDINGS = Object.keys(SOURCE_ENGINE)

// MODE_CONFIG is tree-shaken out of the bundle, so the field size is inlined here.
// Source of truth: MODE_CONFIG.roundRobin.teams in src/engine/sim.ts.
const ROUND_ROBIN_TEAMS = 20
const PARITY_SEED = 20260804

type SeasonParity = {
  rounds: number
  phase: string
  table: { team: number; pts: number; w: number; d: number; l: number; gf: number; ga: number }[]
}

// One deterministic season, driven through whichever engine is passed in. Config parity (what the
// two existing tests check) cannot see a changed xG curve or tie-break; a played-out table can.
function seasonParity(engine: ParityEngine, pool: Squad[]): SeasonParity {
  const rng = engine.mulberry32(PARITY_SEED)
  const formation = engine.FORMATIONS.find((item) => item.id === '4-3-3')!

  let draft = engine.startDraft(pool, formation, rng, 0, false, engine.POT_PICKS)
  let guard = 0
  while (!engine.isDraftDone(draft) && guard++ < 60) {
    const candidates = draft.current.players
      .map((player) => ({ player, slots: engine.eligibleSlotsFor(player, draft) }))
      .filter((entry) => entry.slots.length > 0)
      .sort((left, right) => right.player.overall - left.player.overall)
    if (!candidates.length) break
    draft = engine.pickPlayer(draft, candidates[0].player, candidates[0].slots[0])
  }
  const xi = draft.picks
    .filter(Boolean)
    .map((pick, index) => ({ pos: formation.slots[index].pos, name: pick!.name, overall: pick!.overall }))

  const user = {
    id: 'user',
    name: 'U',
    shortName: 'U',
    colors: { primary: '#000', secondary: '#fff' },
    ratings: engine.ratingsFromXI(xi),
    mods: engine.combineMods(engine.STYLE_MODS.balanced, engine.formationMods(formation)),
    form: 0,
    isUser: true,
  }

  const pots = engine.splitPots(pool).map((pot) => engine.shuffle(pot, rng))
  const spread = [...pots[3], ...pots[3], ...pots[2], ...pots[2], ...pots[1], ...pots[0]]
  const opponents = spread.slice(0, ROUND_ROBIN_TEAMS - 1)
    .map((squad) => engine.squadOpponent(squad))

  const season = engine.createSeason('roundRobin', 'brasileirao', user, xi, opponents, rng)
  let rounds = 0
  while (season.phase === 'league' && rounds < 80) {
    engine.playLeagueRound(season, rng)
    rounds += 1
  }

  return {
    rounds,
    phase: season.phase,
    table: season.table.map((row) => ({
      team: row.team, pts: row.pts, w: row.w, d: row.d, l: row.l, gf: row.gf, ga: row.ga,
    })),
  }
}

interface BundledDuelApi {
  dailyDuelDayIndexForDate(date: string): number
  dailyDuelExtraDayIndexForDate(date: string): number
  resolveDailyDuel(dayIndex: number, squads: readonly Squad[]): DailyDuel
  resolveDailyExtraDuel(dayIndex: number, squads: readonly Squad[]): DailyDuel
  dailyChallengeFor(group: DailyGroup, dayIndex: number): DailyChallenge
  dailyExtraChallengeFor(dayIndex: number): DailyChallenge | null
}

type DuelFingerprint = {
  pool: League
  squadIds: [string, string]
  playerNames: [string, string]
  sideOveralls: [number, number]
  equalizedOverall: number
  equalized: boolean
  source: 'schedule' | 'fallback'
}

type ChallengeFingerprint = Pick<
  DailyChallenge,
  'league' | 'mode' | 'formationId' | 'style' | 'seed' | 'group' | 'stars' | 'encyclopedia'
>

async function loadCommittedBundleDuelApi(): Promise<BundledDuelApi> {
  const bundleUrl = new URL('../supabase/functions/_shared/engineBundle.mjs', import.meta.url)
  const bundleSource = await readFile(bundleUrl, 'utf8')

  // The generated module keeps these functions internal. Expose those exact committed functions
  // only in this in-memory test import so the production bundle and its public API stay untouched.
  const testExports = [
    'export {',
    '  dailyDuelDayIndexForDate,',
    '  dailyDuelExtraDayIndexForDate,',
    '  resolveDailyDuel,',
    '  resolveDailyExtraDuel,',
    '  dailyChallengeFor,',
    '  dailyExtraChallengeFor,',
    '};',
  ].join('\n')
  const moduleUrl = `data:text/javascript;base64,${Buffer.from(`${bundleSource}\n${testExports}`).toString('base64')}`

  return import(/* @vite-ignore */ moduleUrl) as Promise<BundledDuelApi>
}

// Same in-memory re-export trick, for the simulation primitives. It works because the bundle is a
// single unminified chunk, so every module's symbols survive as top-level bindings.
async function loadCommittedBundleEngine(): Promise<ParityEngine> {
  const bundleUrl = new URL(`../${COMMITTED_BUNDLE}`, import.meta.url)
  const bundleSource = await readFile(bundleUrl, 'utf8')
  const testExports = `export {\n${PARITY_BINDINGS.map((name) => `  ${name},`).join('\n')}\n};`
  const moduleUrl = `data:text/javascript;base64,${Buffer.from(`${bundleSource}\n${testExports}`).toString('base64')}`
  return import(/* @vite-ignore */ moduleUrl) as Promise<ParityEngine>
}

function saoPauloToday(): string {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: 'America/Sao_Paulo',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(new Date())
  const part = (type: Intl.DateTimeFormatPartTypes) => parts.find((candidate) => candidate.type === type)?.value
  return `${part('year')}-${part('month')}-${part('day')}`
}

function addCalendarDays(date: string, days: number): string {
  const [year, month, day] = date.split('-').map(Number)
  return new Date(Date.UTC(year, month - 1, day + days)).toISOString().slice(0, 10)
}

function poolData(pool: League): Squad[] {
  const load = POOLS[pool]
  if (!load) throw new Error(`No replay-pool fixture for ${pool}`)
  return load()
}

// The duel draft loads the cup squads in a cup mode, like draftPoolForConfig() and loadPool().
function duelPoolData(plan: DailyDuelPlan): Squad[] {
  const mode = plan.scheduled?.mode
  const cupLoad = mode && isCupMode(mode) ? POOLS[`${plan.pool}Cup`] : undefined
  return cupLoad ? cupLoad() : poolData(plan.pool)
}

function fingerprint(duel: DailyDuel): DuelFingerprint {
  return {
    pool: duel.pool,
    squadIds: [duel.A.squadId, duel.B.squadId],
    playerNames: [duel.A.playerName, duel.B.playerName],
    sideOveralls: [duel.A.overall, duel.B.overall],
    equalizedOverall: duel.equalizedOverall,
    equalized: duel.equalized,
    source: duel.source,
  }
}

function challengeFingerprint(challenge: DailyChallenge | null): ChallengeFingerprint | null {
  if (!challenge) return null
  return {
    league: challenge.league,
    mode: challenge.mode,
    formationId: challenge.formationId,
    style: challenge.style,
    seed: challenge.seed,
    group: challenge.group,
    stars: challenge.stars,
    encyclopedia: challenge.encyclopedia,
  }
}

function resolveOrExplain(
  implementation: 'TypeScript source' | 'committed bundle',
  slot: 'main' | 'extra',
  date: string,
  resolve: () => DailyDuel,
): DailyDuel {
  try {
    return resolve()
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error)
    throw new Error(`${STALE_BUNDLE_MESSAGE}\n${implementation} could not resolve the ${slot} duel for ${date}: ${detail}`, { cause: error })
  }
}

describe('committed engine bundle Daily Duel parity', () => {
  it('matches the TypeScript source day config for both slots from 2026-07-17 through +120 days', async () => {
    const bundled = await loadCommittedBundleDuelApi()

    for (let offset = 0; offset <= 120; offset += 1) {
      const date = addCalendarDays('2026-07-17', offset)
      const sourceMainDay = dailyDuelDayIndexForDate(date)
      const bundledMainDay = bundled.dailyDuelDayIndexForDate(date)
      expect(
        challengeFingerprint(bundled.dailyChallengeFor('br', bundledMainDay)),
        `${STALE_BUNDLE_MESSAGE}\nMain config mismatch for ${date}.`,
      ).toEqual(challengeFingerprint(dailyChallengeFor('br', sourceMainDay)))

      const sourceExtraDay = dailyDuelExtraDayIndexForDate(date)
      const bundledExtraDay = bundled.dailyDuelExtraDayIndexForDate(date)
      expect(
        challengeFingerprint(bundled.dailyExtraChallengeFor(bundledExtraDay)),
        `${STALE_BUNDLE_MESSAGE}\nExtra config mismatch for ${date}.`,
      ).toEqual(challengeFingerprint(dailyExtraChallengeFor(sourceExtraDay)))
    }
  })

  it('matches the TypeScript source for main and extra duels from today through today + 7', async () => {
    const bundled = await loadCommittedBundleDuelApi()
    const today = saoPauloToday()

    for (let offset = 0; offset <= 7; offset += 1) {
      const date = addCalendarDays(today, offset)
      const sourceMainDay = dailyDuelDayIndexForDate(date)
      const bundledMainDay = bundled.dailyDuelDayIndexForDate(date)
      const mainSquads = duelPoolData(dailyDuelPlanForDay(sourceMainDay))
      const sourceMain = fingerprint(resolveOrExplain(
        'TypeScript source',
        'main',
        date,
        () => resolveDailyDuel(sourceMainDay, mainSquads),
      ))
      const bundledMain = fingerprint(resolveOrExplain(
        'committed bundle',
        'main',
        date,
        () => bundled.resolveDailyDuel(bundledMainDay, mainSquads),
      ))

      expect(bundledMain, `${STALE_BUNDLE_MESSAGE}\nMain duel mismatch for ${date}.`).toEqual(sourceMain)

      const sourceExtraDay = dailyDuelExtraDayIndexForDate(date)
      const bundledExtraDay = bundled.dailyDuelExtraDayIndexForDate(date)
      const extraSquads = duelPoolData(dailyExtraDuelPlanForDay(sourceExtraDay))
      const sourceExtra = fingerprint(resolveOrExplain(
        'TypeScript source',
        'extra',
        date,
        () => resolveDailyExtraDuel(sourceExtraDay, extraSquads),
      ))
      const bundledExtra = fingerprint(resolveOrExplain(
        'committed bundle',
        'extra',
        date,
        () => bundled.resolveDailyExtraDuel(bundledExtraDay, extraSquads),
      ))

      expect(bundledExtra, `${STALE_BUNDLE_MESSAGE}\nExtra duel mismatch for ${date}.`).toEqual(sourceExtra)
    }
  })
})

describe('engine fingerprint and bundle content parity', () => {
  it('matches the fingerprint generated from the current sources', async () => {
    const out = await mkdtemp(join(tmpdir(), 'engine-fingerprint-'))
    try {
      const { moduleIds } = await buildBundleInto(out)
      const { fingerprint, inputs } = computeEngineFingerprint({ root: REPO_ROOT, moduleIds })

      expect(inputs).toContain('src/data/clubWorldCupPool.ts')
      expect(inputs.length, 'the fingerprint input set collapsed — check the squads walk').toBeGreaterThan(900)
      expect(
        fingerprint,
        [
          'src/engine/engineFingerprint.generated.ts is stale: a result-affecting file changed.',
          REBUILD_AND_REDEPLOY,
        ].join(' '),
      ).toBe(ENGINE_FINGERPRINT)
    } finally {
      await rm(out, { recursive: true, force: true })
    }
  })

  it('is a byte-identical rebuild of the committed bundle', async () => {
    const out = await mkdtemp(join(tmpdir(), 'engine-bundle-'))
    try {
      await buildBundleInto(out)
      const [rebuilt, committed] = await Promise.all([
        readFile(join(out, 'engineBundle.mjs')),
        readFile(resolve(REPO_ROOT, COMMITTED_BUNDLE)),
      ])
      expect(
        rebuilt.equals(committed),
        `The committed engine bundle does not match a fresh build of its sources. ${REBUILD_AND_REDEPLOY}`,
      ).toBe(true)
    } finally {
      await rm(out, { recursive: true, force: true })
    }
  })

  it('plays a deterministic season to the same result as the TypeScript source', async () => {
    const bundled = await loadCommittedBundleEngine()
    const pool = poolData('brasileirao')

    const sourceResult = seasonParity(SOURCE_ENGINE, pool)
    const bundledResult = seasonParity(bundled, pool)

    // Guard the guard: a season that never played would make the comparison vacuously true.
    expect(sourceResult.rounds).toBeGreaterThan(0)
    expect(sourceResult.table.length).toBe(ROUND_ROBIN_TEAMS)
    expect(sourceResult.table.reduce((total, row) => total + row.gf, 0)).toBeGreaterThan(0)

    expect(
      bundledResult,
      [
        'The committed bundle simulates a different result than the TypeScript source.',
        'Something under src/engine changed without rebuilding the bundle.',
        REBUILD_AND_REDEPLOY,
      ].join(' '),
    ).toEqual(sourceResult)
  })
})


describe('committed multiplayer draft verification for the new competitions', () => {
  it.each(['copaamerica', 'clubworldcup'] as const)('verifies a %s draft from its competition pool', async (competition) => {
    const source = await readFile(resolve(REPO_ROOT, COMMITTED_BUNDLE), 'utf8')
    const bundled = await import(/* @vite-ignore */ `data:text/javascript;base64,${Buffer.from(source).toString('base64')}`) as {
      verifyMultiplayerDraftTrace: typeof verifyMultiplayerDraftTrace
    }
    const createdAt = '2026-09-08T03:00:00.000Z'
    const room: MultiplayerRoom = {
      id: 'new-competition-room', code: 'ABC123', visibility: 'private',
      competition, league: competition, mode: competition,
      capacity: competition === 'copaamerica' ? 16 : 32,
      status: 'drafting', seed: 20260908, host_player_id: 'player-1',
      current_round: 0, live_state: null, settings: {},
      created_at: createdAt, updated_at: createdAt, started_at: createdAt,
    }
    const player: MultiplayerPlayer = {
      id: 'player-1', room_id: room.id, slot_number: 1, display_name: 'Player',
      formation_id: '4-3-3', draft_status: 'drafting', picks_count: 0,
      average: null, xi: null, confirmed_at: null, joined_at: createdAt, last_seen_at: createdAt, user_key: null,
    }
    const pool = poolData(competition)
    const formation = FORMATIONS.find((item) => item.id === player.formation_id)!
    const budget = rerollBudget(false, true)
    let draft = startDraft(pool, formation,
      mulberry32(deriveMultiplayerDraftSeed(room.seed, player.slot_number)),
      budget.total, false, potPicksFor(room.mode), budget.adGated)
    const ops: MultiplayerDraftTraceOp[] = []
    while (!isDraftDone(draft)) {
      const option = draft.current.players
        .map((candidate, index) => ({ candidate, index, slots: eligibleSlotsFor(candidate, draft) }))
        .find((entry) => entry.slots.length > 0)
      if (!option) throw new Error('The draft has no eligible player.')
      ops.push(['p', option.index, option.slots[0]])
      draft = pickPlayer(draft, option.candidate, option.slots[0])
    }
    const xi = draft.picks.map((pick, index) => ({
      pos: formation.slots[index].pos, name: pick!.name, overall: pick!.overall,
    }))
    const pools = {
      engineVersion: ENGINE_VERSION, pool: `multi-${competition}`,
      pools: { [`${competition}:base`]: pool },
    }
    expect(bundled.verifyMultiplayerDraftTrace(room, player, ops, xi, true, pools)).toEqual({ status: 'match', xi })
    const forged = xi.map((entry, index) => index === 0 ? { ...entry, overall: entry.overall + 1 } : entry)
    expect(bundled.verifyMultiplayerDraftTrace(room, player, ops, forged, true, pools)).toEqual({ status: 'mismatch', reason: 'xi:0' })
  })
})
