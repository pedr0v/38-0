// Engine CPU time for server-side multiplayer work (issue #1, Phase 0 design fact).
// Not part of the test suite. Measures the committed engine bundle and the live draft module.
// `tsc -b` (and so `npm run check`) typechecks this file through tsconfig.scripts.json; esbuild
// below only bundles it.
//
// Run from the repo root (exports the replay pools locally; never uploads):
//   node scripts/build-engine-bundle.mjs --skip-engine --export-replay-pools --out-dir=$TMPDIR/mp-pools
//   npx esbuild scripts/mp-refactor/engine-cpu-bench.ts --bundle --platform=node --format=esm \
//     --target=node22 --outfile=$TMPDIR/mp-bench.mjs '--define:import.meta.env={"SSR":true}'
//   POOLS_DIR=$TMPDIR/mp-pools ITER=9 node $TMPDIR/mp-bench.mjs
//
// The code is synchronous and single-threaded, so wall time is close to CPU time;
// the numbers come from process.cpuUsage().
import { readFileSync } from 'node:fs'
import { performance } from 'node:perf_hooks'
import {
  buildAuthoritativeMultiplayerAutoDrafts,
  buildAuthoritativeMultiplayerLiveRound,
  ENGINE_VERSION,
} from '../../supabase/functions/_shared/engineBundle.mjs'
import type { ReplayPoolData } from '../../supabase/functions/_shared/engineBundle.d.ts'
import {
  advanceLiveDraft,
  applyLiveDraftAct,
  buildLiveDraftStatics,
  combineLiveDraftPool,
  initialLiveDraftState,
  liveDraftView,
  liveDraftXI,
  LIVE_DRAFT_RULES,
  type LiveDraftRandom,
} from '../../src/multiplayerLiveDraft'
import { LIVE_DRAFT_STAR_SQUAD_IDS } from '../../src/multiplayerLiveDraftStars'

const POOLS = process.env.POOLS_DIR!
const ITER = Number(process.env.ITER ?? 7)

function cpu<T>(fn: () => T): { ms: number; cpuMs: number; value: T } {
  const c0 = process.cpuUsage()
  const t0 = performance.now()
  const value = fn()
  const ms = performance.now() - t0
  const c = process.cpuUsage(c0)
  return { ms, cpuMs: (c.user + c.system) / 1000, value }
}
function stats(xs: number[]) {
  const s = [...xs].sort((a, b) => a - b)
  return { first: +xs[0].toFixed(1), median: +s[Math.floor(s.length / 2)].toFixed(1), max: +s.at(-1)!.toFixed(1) }
}

// Seeded uint32 source for the live draft builder, the same one tests/liveDraft.test.ts uses.
// The server passes a CSPRNG; a fixed seed keeps the bench reproducible.
function seededRandom(seed: number): LiveDraftRandom {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = Math.imul(a ^ (a >>> 15), 1 | a)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return (t ^ (t >>> 14)) >>> 0
  }
}

// The engine entry points take plain records, so the hand-built rows stay records too.
type Row = Record<string, unknown>
// The slice of an auto-draft result that confirmedFromDrafts reads.
type AutoDraft = { slotNumber: number; displayName: string; average: unknown; xi: unknown }
function toAutoDraft(row: Row): AutoDraft {
  if (typeof row.slotNumber !== 'number' || typeof row.displayName !== 'string') {
    throw new Error('auto-draft result row lacks a numeric slotNumber or a string displayName')
  }
  return { slotNumber: row.slotNumber, displayName: row.displayName, average: row.average, xi: row.xi }
}
// Replay pool file written by build-engine-bundle.mjs --export-replay-pools; only `pools` is read.
function readPools(group: string): ReplayPoolData {
  const path = `${POOLS}/v${ENGINE_VERSION}/${group}.json`
  const data: unknown = JSON.parse(readFileSync(path, 'utf8'))
  if (typeof data !== 'object' || data === null || !('pools' in data) || typeof data.pools !== 'object' || data.pools === null) {
    throw new Error(`${path} is not a replay pool file: expected an object with a "pools" record`)
  }
  return data as ReplayPoolData
}
function room(over: Row): Row {
  return {
    id: 'room-bench', code: 'BENCH1', visibility: 'public', status: 'drafting', seed: 424242,
    host_player_id: 'p1', current_round: 0, live_state: null, engine_version: ENGINE_VERSION,
    created_at: '2026-10-30T12:00:00.000Z', updated_at: '2026-10-30T12:00:00.000Z', started_at: '2026-10-30T12:00:00.000Z',
    settings: { formationId: '4-3-3', roundSpeed: 'fast' }, ...over,
  }
}
function humans(n: number, roomId = 'room-bench') {
  return Array.from({ length: n }, (_, i) => ({
    id: `p${i + 1}`, room_id: roomId, slot_number: i + 1, display_name: `Humano ${i + 1}`, is_cpu: false,
    draft_status: 'drafting', picks_count: 0, average: null, xi: null, formation_id: '4-3-3',
    joined_at: '2026-10-30T12:00:00.000Z', last_seen_at: '2026-10-30T12:00:00.000Z', confirmed_at: null,
  }))
}
function confirmedFromDrafts(drafts: AutoDraft[], humanCount: number): Row[] {
  return drafts.map((d) => ({
    id: `p${d.slotNumber}`, room_id: 'room-bench', slot_number: d.slotNumber, display_name: d.displayName,
    is_cpu: d.slotNumber > humanCount, draft_status: 'confirmed', picks_count: 11, average: d.average, xi: d.xi,
    formation_id: '4-3-3', confirmed_at: '2026-10-30T12:03:00.000Z', joined_at: '2026-10-30T12:00:00.000Z',
    last_seen_at: '2026-10-30T12:00:00.000Z',
  }))
}

function playTournament(r: Row, players: Row[]) {
  let live: Row | null = null
  const perRound: number[] = []
  let round = 0
  while (round < 60) {
    const res = cpu(() => buildAuthoritativeMultiplayerLiveRound({ ...r, status: 'live', current_round: round, live_state: live }, players, 'fast'))
    if (!res.value) break
    perRound.push(res.cpuMs)
    live = res.value
    round++
    if (live.tournamentComplete) break
  }
  return { rounds: round, totalCpuMs: perRound.reduce((a, b) => a + b, 0), maxRoundCpuMs: Math.max(...perRound), complete: !!live?.tournamentComplete }
}

const scenarios: Record<string, unknown> = {}
const out = { node: process.version, engineVersion: ENGINE_VERSION, iterations: ITER, scenarios }

function scenario(name: string, group: string, over: Row, humanCount: number) {
  const parse = cpu(() => readPools(group))
  const pools = parse.value
  const r = room(over)
  const autoMs: number[] = []
  let drafts: AutoDraft[] = []
  for (let i = 0; i < ITER; i++) {
    const res = cpu(() => buildAuthoritativeMultiplayerAutoDrafts(r, humans(humanCount), pools))
    autoMs.push(res.cpuMs)
    drafts = res.value.map(toAutoDraft)
  }
  const players = confirmedFromDrafts(drafts, humanCount)
  const tour: ReturnType<typeof playTournament>[] = []
  // All seats human: no fast-forward when the only human is out, so every round runs.
  const allHuman = confirmedFromDrafts(drafts, drafts.length)
  for (let i = 0; i < Math.min(ITER, 3); i++) tour.push(playTournament(r, allHuman))
  void players
  scenarios[name] = {
    pool: group, poolFileMB: +(readFileSync(`${POOLS}/v${ENGINE_VERSION}/${group}.json`).length / 1e6).toFixed(2),
    poolParseCpuMs: +parse.cpuMs.toFixed(1),
    seats: r.capacity, autoDraftedSeats: drafts.length,
    autoDraftCpuMs: stats(autoMs),
    tournament: {
      rounds: tour[0].rounds, complete: tour[0].complete,
      totalCpuMs: stats(tour.map((t) => t.totalCpuMs)),
      maxRoundCpuMs: stats(tour.map((t) => t.maxRoundCpuMs)),
    },
  }
}

scenario('worldcup-48', 'multi-selecoes', { competition: 'worldcup', league: 'selecoes', mode: 'worldcup', capacity: 48 }, 1)
scenario('worldcup-48-stars', 'multi-selecoes', { competition: 'worldcup', league: 'selecoes', mode: 'worldcup', capacity: 48, settings: { formationId: '4-3-3', roundSpeed: 'fast', stars: true } }, 1)
scenario('worldcup2026-48', 'multi-wc2026', { competition: 'worldcup2026', league: 'wc2026', mode: 'worldcup', capacity: 48 }, 1)
scenario('copadobrasil-64', 'multi-copadobrasil', { competition: 'copadobrasil', league: 'brasileirao', mode: 'copadobrasil', capacity: 64 }, 1)
scenario('weekend-32-knockout', 'multi-weekend', { competition: 'weekend', league: 'brasileirao', mode: 'copadobrasil', capacity: 32 }, 1)
scenario('weekend-16-groups', 'multi-weekend', { competition: 'weekend', league: 'brasileirao', mode: 'copadobrasil', capacity: 16, settings: { formationId: '4-3-3', roundSpeed: 'fast', liveDraft: 1, stars: true } }, 1)

// Live draft (Weekend, rules 3, 16 humans): build statics, then advance every phase with acts.
{
  const { pools } = readPools('multi-weekend')
  const hs = humans(16).map((h) => ({ playerId: h.id, displayName: h.display_name, formationId: '4-3-3' }))
  const buildMs: number[] = []
  const runMs: number[] = []
  const maxStepMs: number[] = []
  let rounds = 0
  for (let i = 0; i < ITER; i++) {
    const t0 = 1_800_000_000_000
    const built = cpu(() => buildLiveDraftStatics({ random: seededRandom(1234 + i), nowMs: t0, humans: hs, pool: combineLiveDraftPool(pools), starIds: LIVE_DRAFT_STAR_SQUAD_IDS, rules: LIVE_DRAFT_RULES }))
    buildMs.push(built.cpuMs)
    const { core, heavy } = built.value
    let state = initialLiveDraftState(core)
    let total = 0
    let worst = 0
    for (let now = t0; now < t0 + 12 * 60_000 && !state.done; now += 1_000) {
      const step = cpu(() => {
        let s = advanceLiveDraft(core, state, heavy, now).state
        for (const h of hs) {
          const view = liveDraftView(core, s, h.playerId, now)
          const ids = (view.squad?.players ?? []).map((p) => p.i)
          if (ids.length === 0) continue
          // Spread choices so humans contest some players and race for others.
          const k = Number(h.playerId.slice(1)) % ids.length
          const pick = view.phase === 'race' ? ids[k] : [ids[k], ids[(k + 3) % ids.length]]
          s = applyLiveDraftAct(core, s, h.playerId, pick, now).state
        }
        return s
      })
      state = step.value
      total += step.cpuMs
      worst = Math.max(worst, step.cpuMs)
    }
    rounds = state.rounds.length
    for (const h of hs) liveDraftXI(core, state, h.playerId)
    runMs.push(total)
    maxStepMs.push(worst)
  }
  const sz = buildLiveDraftStatics({ random: seededRandom(1), nowMs: 0, humans: hs, pool: combineLiveDraftPool(pools), starIds: LIVE_DRAFT_STAR_SQUAD_IDS, rules: LIVE_DRAFT_RULES })
  scenarios['live-draft-16-rules3'] = {
    coreKB: +(JSON.stringify(sz.core).length / 1024).toFixed(1), heavyKB: +(JSON.stringify(sz.heavy).length / 1024).toFixed(1),
    rounds, buildStaticsCpuMs: stats(buildMs), wholeDraftCpuMs: stats(runMs), maxOneSecondTickCpuMs: stats(maxStepMs),
  }
}

console.log(JSON.stringify(out, null, 1))
