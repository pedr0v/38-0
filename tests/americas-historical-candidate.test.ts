// Offline acceptance, not an activation test. Default covers the untouched catalog;
// AMERICAS_CANDIDATE=1 requires real staged squads for BOTH leagues (never pool.json).
// AMERICAS_RELEASE_REF=9fd71e8c also compares the untouched exports with the local release ref.
import { execFileSync, spawnSync } from 'node:child_process'
import { cpSync, existsSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { DENO_MODULE_FLAGS } from '../scripts/denoModules.mjs'
import { CLIENT_BUILD_ID } from '../src/clientBuild'
import { americasClubYearKey, type AmericasLeague } from '../src/data/americasLeagues'
import { getPool, loadPool } from '../src/data/squads'
import type { Squad } from '../src/data/types'
import { ENGINE_VERSION, SUPPORTED_ENGINE_VERSIONS } from '../src/engine/engineVersion'
import { canSign, canSignMidSeasonPlayer, isDraftDone, midSeasonDraftDone, nextSquad, reroll, rerollSquad, rosterDraftDone, sign, signMidSeasonPlayer } from '../src/engine/draft'
import { FORMATIONS } from '../src/engine/formations'
import { applyFatigue, autoPickLineup, generateMatchIncidents, lineupToXI, type RosterPlayer } from '../src/engine/roster'
import { managerMidSeasonDraftReady, playLeagueRound, playPlayoffLeg } from '../src/engine/season'
import { ratingsFromXI } from '../src/engine/team'
import { mulberry32 } from '../src/engine/rng'
import type { XIEntry } from '../src/engine/sim'
import { buildSeasonFlow, buildUserTeam, startDraftFlow, startMidSeasonDraftFlow, xiFromDraft, xiFromRosterDraft } from '../src/gameFlow'
import { autoCompleteMultiplayerDraft, replayDraftTraceOps } from '../src/multiplayerDraft'
import type { GameConfig } from '../src/screens/Home'
import { multiplayerReplayPoolPath, readReplayPoolFile } from '../supabase/functions/_shared/multiplayerAutoDrafts'
import { honestConfirm } from './mpRoomPools'
import { SEASON_7_DAY } from './season7'
import { SLOW_CHILD_TIMEOUT_MS, spawnTimeoutMs } from './spawn-timeout'

// Substitute only the catalog boundary. Draft, opponent draw and match simulation are real;
// the override is populated from the staged input and never mutates the cached live array.
const catalog = vi.hoisted(() => new Map<string, Squad[]>())
vi.mock('../src/data/squads', async (importOriginal) => {
  const original = await importOriginal<typeof import('../src/data/squads')>()
  return {
    ...original,
    getPool: (...args: Parameters<typeof original.getPool>) => {
      const [league, isCup, version] = args
      return !isCup && version === ENGINE_VERSION && catalog.has(league) ? catalog.get(league)! : original.getPool(...args)
    },
  }
})

const ROOT = resolve(__dirname, '..')
const RELEASE = process.env.AMERICAS_RELEASE_REF
const CANDIDATE = process.env.AMERICAS_CANDIDATE === '1'
const EXPORT_INPUT_PATHS = ['package.json', 'scripts', 'src', 'supabase/functions/_shared']
const MODE = 'knockout2002'
const LEAGUES = [
  { league: 'ligamx', capacity: 18, regular: 17, total: 23 },
  { league: 'argentina', capacity: 30, regular: 16, total: 20 },
] as const
const SEEDS = Array.from({ length: 32 }, (_, i) => i + 1)
const denoAvailable = spawnSync('deno', ['--version'], { stdio: 'ignore' }).status === 0
const staged = new Map<AmericasLeague, { squad: Squad; raw: string }[]>()
const pools = new Map<string, Squad[]>()
let scratch: string

function poolFile(dir: string, league: AmericasLeague) {
  return join(dir, multiplayerReplayPoolPath(`multi-${league}`, ENGINE_VERSION))
}

function exportPools(root: string, out: string) {
  execFileSync(process.execPath, ['scripts/build-engine-bundle.mjs', '--skip-engine', '--export-replay-pools', `--out-dir=${out}`], { cwd: root, timeout: spawnTimeoutMs(SLOW_CHILD_TIMEOUT_MS) })
}

function assertExports(before: string, after: string, version: number, expectedChanges: string[]) {
  const left = join(before, `v${version}`)
  const right = join(after, `v${version}`)
  const files = readdirSync(left).sort()
  expect(readdirSync(right).sort()).toEqual(files)
  const stableBytes = (path: string) => readFileSync(path, 'utf8').replace(/"generatedAt":"[^"]+",/, '')
  const changes = files.filter((file) => stableBytes(join(left, file)) !== stableBytes(join(right, file)))
  expect(changes).toEqual(expectedChanges)
  console.info(`[americas exports] v${version}: ${files.length} groups, changed=${JSON.stringify(changes)}`)
}

beforeAll(async () => {
  for (const { league } of LEAGUES) {
    await loadPool(league, false, ENGINE_VERSION)
    const base = getPool(league, false, ENGINE_VERSION)
    pools.set(`base:${league}`, base)
    if (!CANDIDATE) continue
    const dir = join(ROOT, 'data-staging', league)
    const files = existsSync(dir) ? readdirSync(dir).filter((file) => file.endsWith('.json') && file !== 'pool.json').sort() : []
    expect(files.length, `no staged squad JSON in data-staging/${league}`).toBeGreaterThan(0)
    const additions = files.map((file) => {
      const raw = readFileSync(join(dir, file), 'utf8')
      const squad: Squad = JSON.parse(raw)
      expect(`${squad.id}.json`).toBe(file)
      expect(squad.league).toBe(league)
      expect(squad.players.length, squad.id).toBeGreaterThanOrEqual(11)
      return { squad, raw }
    })
    staged.set(league, additions)
    const combined = [...base, ...additions.map(({ squad }) => squad)]
    const ids = combined.map((squad) => squad.id)
    const clubYears = combined.map(americasClubYearKey)
    expect(new Set(ids).size, `${league}: duplicate squad id`).toBe(ids.length)
    expect(new Set(clubYears).size, `${league}: duplicate club/year`).toBe(clubYears.length)
  }

  scratch = mkdtempSync(join(tmpdir(), '38nil-americas-'))
  exportPools(ROOT, join(scratch, 'base'))
  const linkDependencies = (tree: string) => symlinkSync(realpathSync(join(ROOT, 'node_modules')), join(tree, 'node_modules'), 'dir')
  if (RELEASE) {
    const releaseTree = mkdtempSync(join(scratch, 'release-'))
    const archive = join(scratch, 'release.tar')
    const revision = execFileSync('git', ['rev-parse', '--verify', '--end-of-options', `${RELEASE}^{commit}`], { cwd: ROOT, encoding: 'utf8' }).trim()
    execFileSync('git', ['archive', '--format=tar', `--output=${archive}`, revision, ...EXPORT_INPUT_PATHS], { cwd: ROOT })
    execFileSync('tar', ['-xf', archive, '-C', releaseTree])
    linkDependencies(releaseTree)
    exportPools(releaseTree, join(scratch, 'release'))
    for (const version of SUPPORTED_ENGINE_VERSIONS) assertExports(join(scratch, 'release'), join(scratch, 'base'), version, [])
  }

  if (CANDIDATE) {
    const overlay = mkdtempSync(join(scratch, 'overlay-'))
    for (const path of EXPORT_INPUT_PATHS) cpSync(join(ROOT, path), join(overlay, path), { recursive: true })
    linkDependencies(overlay)
    for (const { league } of LEAGUES) {
      for (const { squad, raw } of staged.get(league)!) {
        writeFileSync(join(overlay, 'src/data/squads', league, `${squad.id}.json`), raw, { flag: 'wx' })
      }
    }
    // Direct overlay, before a future activation freezes the v7 league chunks. Prove that
    // even this unversioned probe moves only those two exports, not legacy Libertadores/Daily.
    exportPools(overlay, join(scratch, 'candidate'))
    for (const version of SUPPORTED_ENGINE_VERSIONS) {
      assertExports(join(scratch, 'base'), join(scratch, 'candidate'), version, ['multi-argentina.json', 'multi-ligamx.json'])
    }
    for (const { league } of LEAGUES) {
      const file = JSON.parse(readFileSync(poolFile(join(scratch, 'candidate'), league), 'utf8'))
      const baseFile = JSON.parse(readFileSync(poolFile(join(scratch, 'base'), league), 'utf8'))
      const base = pools.get(`base:${league}`)!
      const additions = staged.get(league)!.map(({ squad }) => squad)
      const byId = new Map([...base, ...additions].map((squad) => [squad.id, squad]))
      const exported: Squad[] = file.pools[`${league}:base`]
      const addedIds = new Set(additions.map((squad) => squad.id))
      expect(exported.filter((squad) => !addedIds.has(squad.id))).toEqual(baseFile.pools[`${league}:base`])
      expect(exported.map((squad) => squad.id).sort()).toEqual([...byId.keys()].sort())
      pools.set(`candidate:${league}`, exported.map((squad) => byId.get(squad.id)!))
    }
  }
}, SLOW_CHILD_TIMEOUT_MS)

afterAll(() => {
  if (scratch) rmSync(scratch, { recursive: true, force: true })
})

const signature = (items: unknown[]) => JSON.stringify(items)
const unique = (values: unknown[]) => new Set(values).size
const lineupKey = (xi: XIEntry[]) => signature(xi.map(({ pos, name, overall }) => [pos, name, overall]))
const config = (league: AmericasLeague, stars: boolean, manager: boolean, seed: number): GameConfig => ({
  league, mode: MODE, stars, manager, encyclopedia: false, formationId: '4-3-3', style: 'balanced',
  teamName: 'Acceptance XI', seed, engineVersion: ENGINE_VERSION,
})

async function playSolo(cfg: GameConfig, expected: typeof LEAGUES[number]) {
  const { draft, rosterDraft, rng } = await startDraftFlow(cfg, false)
  const offers: string[] = []
  let xi: XIEntry[]
  let squadIds: string[]
  let managerRoster: RosterPlayer[] | undefined
  expect(Boolean(rosterDraft)).toBe(cfg.manager)
  if (rosterDraft) {
    let roster = rosterDraft
    offers.push(roster.current.id)
    roster = rerollSquad(roster) // exercise the real reroll, not just the opener
    for (let step = 0; !rosterDraftDone(roster) && step < 40; step++) {
      if (roster.current.id !== offers.at(-1)) offers.push(roster.current.id)
      const player = roster.current.players.filter((entry) => canSign(roster, entry, roster.current.id))
        .sort((a, b) => b.overall - a.overall)[0]
      const next = player ? sign(roster, player) : nextSquad(roster)
      expect(next, `Técnico stalled at seed ${cfg.seed}`).not.toBe(roster)
      roster = next
    }
    expect(rosterDraftDone(roster)).toBe(true)
    managerRoster = roster.roster
    const formation = FORMATIONS.find((item) => item.id === cfg.formationId)!
    squadIds = autoPickLineup(managerRoster, formation).flatMap((index) => index === null ? [] : [managerRoster![index].squadId])
    xi = xiFromRosterDraft(roster, cfg)
  } else {
    expect(draft).not.toBeNull()
    offers.push(draft!.current.id)
    let cursor = reroll(draft!)
    const done = autoCompleteMultiplayerDraft(cursor, (op) => {
      offers.push(cursor.current.id)
      const next = replayDraftTraceOps(cursor, [op], 'solo')
      if (!next.ok) throw new Error(`could not follow solo pick, seed ${cfg.seed}: ${next.reason}`)
      cursor = next.draft
    })
    expect(isDraftDone(done)).toBe(true)
    squadIds = done.picks.flatMap((pick) => pick ? [pick.squadId] : [])
    xi = xiFromDraft(done)
  }
  expect(xi).toHaveLength(11)
  expect(squadIds).toHaveLength(11)
  const { season } = await buildSeasonFlow(cfg, buildUserTeam(cfg, xi), xi, rng)
  const field = season.teams.filter((team) => !team.isUser).map((team) => team.id)
  expect(field).toHaveLength(expected.capacity - 1)
  expect(unique(field)).toBe(field.length)
  expect(season.fixtures).toHaveLength(expected.regular)
  // Pin the match RNG (unseeded solo otherwise uses wall-clock/entropy).
  const matchRng = mulberry32(cfg.seed! ^ 0x3800)
  let qualified = false
  for (let i = 0; i < expected.total && (season.phase === 'league' || season.phase === 'playoffs'); i++) {
    qualified ||= season.phase === 'playoffs'
    const play = season.phase === 'league' ? playLeagueRound : playPlayoffLeg
    if (!managerRoster) {
      play(season, matchRng)
      continue
    }
    if (managerMidSeasonDraftReady(season, expected.total)) {
      let mid = await startMidSeasonDraftFlow(cfg, managerRoster, matchRng)
      for (let pick = 0; pick < 3 && !midSeasonDraftDone(mid); pick++) {
        offers.push(mid.current.id)
        const best = mid.current.players.filter((entry) => canSignMidSeasonPlayer(mid, entry)).sort((a, b) => b.overall - a.overall)[0]
        expect(best, `Técnico reinforcement stalled at seed ${cfg.seed}`).toBeDefined()
        mid = signMidSeasonPlayer(mid, best)
      }
      expect(midSeasonDraftDone(mid)).toBe(true)
      managerRoster = mid.roster
      season.midSeasonDraftDone = true
    }
    const formation = FORMATIONS.find((item) => item.id === cfg.formationId)!
    const lineup = autoPickLineup(managerRoster, formation)
    const nextXI = lineupToXI(managerRoster, lineup, formation)
    season.xiByTeam[season.userIndex] = nextXI
    season.teams[season.userIndex].ratings = ratingsFromXI(nextXI)
    const match = play(season, matchRng)
    if (match) match.incidents = generateMatchIncidents(managerRoster, lineup, matchRng)
    applyFatigue(managerRoster, lineup, {}, {}, matchRng)
  }
  if (cfg.manager) expect(season.midSeasonDraftDone).toBe(true)
  expect(['champion', 'eliminated', 'failed']).toContain(season.phase)
  expect(season.history.length).toBeGreaterThanOrEqual(expected.regular)
  expect(season.history.length).toBeLessThanOrEqual(expected.total)
  return { offers, field, xi: lineupKey(xi), squadIds, qualified, won: season.phase === 'champion' }
}

const editions = CANDIDATE ? ['base', 'candidate'] as const : ['base'] as const
for (const leagueSpec of LEAGUES) {
  const { league, capacity, total } = leagueSpec
  describe(league, () => {
    it.each([[false, false], [true, false], [false, true], [true, true]])('completes seeded solo campaigns (Stars=%s, Técnico=%s)', async (stars, manager) => {
      const byEdition = new Map<string, Awaited<ReturnType<typeof playSolo>>[]>()
      for (const edition of editions) {
        const pool = pools.get(`${edition}:${league}`)!
        if (edition === 'candidate') catalog.set(league, pool)
        try {
          const runs = []
          for (const seed of SEEDS) runs.push(await playSolo(config(league, stars, manager, seed), leagueSpec))
          expect(await playSolo(config(league, stars, manager, SEEDS[0]), leagueSpec)).toEqual(runs[0])
          byEdition.set(edition, runs)
          const clubById = new Map(pool.map((squad) => [squad.id, squad.club]))
          const offerIds = runs.flatMap((run) => run.offers)
          const fieldIds = runs.flatMap((run) => run.field)
          const xiSquadIds = runs.flatMap((run) => run.squadIds)
          const base = byEdition.get('base')!
          const stagedIds = new Set(staged.get(league)?.map(({ squad }) => squad.id))
          const summary = {
            league, edition, stars, manager, seeds: runs.length, squads: pool.length, clubs: unique(pool.map((squad) => squad.club)),
            offerSquads: unique(offerIds), offerClubs: unique(offerIds.map((id) => clubById.get(id))),
            opponentSquads: unique(fieldIds), opponentClubs: unique(fieldIds.map((id) => clubById.get(id))),
            openingOffers: unique(runs.map((run) => run.offers[0])), offerSequences: unique(runs.map((run) => signature(run.offers))),
            uniqueXI: unique(runs.map((run) => run.xi)), xiClubs: unique(xiSquadIds.map((id) => clubById.get(id))),
            distinctFields: unique(runs.map((run) => signature([...run.field].sort()))),
            stagedOffers: unique(offerIds.filter((id) => stagedIds.has(id))), stagedOpponents: unique(fieldIds.filter((id) => stagedIds.has(id))),
            stagedXiSquads: unique(xiSquadIds.filter((id) => stagedIds.has(id))),
            changedOfferSeeds: runs.filter((run, i) => signature(run.offers) !== signature(base[i].offers)).length,
            changedXISeeds: runs.filter((run, i) => run.xi !== base[i].xi).length,
            qualified: runs.filter((run) => run.qualified).length, champions: runs.filter((run) => run.won).length,
          }
          console.info('[americas solo]', JSON.stringify(summary))
          expect([...offerIds, ...fieldIds].every((id) => clubById.has(id))).toBe(true)
          expect(summary.openingOffers).toBeGreaterThan(1)
          expect(summary.uniqueXI).toBeGreaterThan(1)
          expect(summary.distinctFields).toBeGreaterThan(1)
          if (edition === 'candidate') {
            expect(summary.stagedOffers).toBeGreaterThan(0)
            expect(summary.changedXISeeds).toBeGreaterThan(0)
          }
        } finally {
          catalog.delete(league)
        }
      }
    }, 90_000)

    it.skipIf(!denoAvailable && !CANDIDATE)('runs the legacy Deno router from private draft through finished (mocked persistence)', async () => {
      const signatures = new Map<string, string>()
      for (const edition of editions) for (const stars of [false, true]) for (const seed of [29, 997, 654321]) {
        const path = poolFile(join(scratch, edition), league)
        const pool = await readReplayPoolFile(readFileSync(path, 'utf8'), `multi-${league}`, ENGINE_VERSION)
        expect(pool).not.toBeNull()
        const room = { seed, league, mode: MODE, stars, engineVersion: ENGINE_VERSION }
        const drafts = [1, 2].map((slot) => honestConfirm(room, pool!, { slot, formationId: '4-3-3', member: false }, 1))
        drafts.forEach((draft) => expect(draft.xi).toHaveLength(11))
        const key = `${stars}:${seed}`
        const lineups = signature(drafts.map(({ xi }) => xi))
        if (edition === 'base') signatures.set(key, lineups)
        else expect(lineups).not.toBe(signatures.get(key))
        const result = spawnSync('deno', ['run', '--cached-only', '--no-check', '--allow-import',
          `--allow-read=${scratch}`, '--allow-env',
          ...DENO_MODULE_FLAGS, 'tests/deno/americas-legacy-room.ts'], {
          cwd: ROOT, encoding: 'utf8', timeout: spawnTimeoutMs(),
          input: JSON.stringify({ ...room, capacity, total, path, poolHash: pool!.contentHash, now: SEASON_7_DAY, clientBuildId: CLIENT_BUILD_ID, drafts }),
          env: Object.fromEntries(['PATH', 'HOME', 'DENO_DIR', 'XDG_CACHE_HOME'].flatMap((key) => process.env[key] ? [[key, process.env[key]]] : [])),
        })
        expect(result.status, `${edition}/${league}/${stars}: ${result.error ?? ''}\n${result.stderr}\n${result.stdout}`).toBe(0)
        const report = JSON.parse(result.stdout.trim())
        console.info('[americas legacy router / mocked DB]', JSON.stringify({ edition, league, stars, seed, poolHash: pool!.contentHash, ...report }))
        expect(report).toMatchObject({ status: 'finished', rounds: total, cpus: capacity - 2, confirmations: 2, progressWrites: 2, poolReads: 1, mockedResultRows: 2 })
      }
    }, SLOW_CHILD_TIMEOUT_MS)
  })
}
