// Engine v8 ships the day before it starts and switches by itself at the start of season 7, 0h of
// Monday 30 November 2026 in Brasília (03:00 UTC), with no deploy at midnight. Until then this build
// plays engine v7 exactly as the v7 build did; a game, a Daily or a room keeps the version it started
// on, so a run started at 23h59 and finished at 0h01 stays a v7 run, also for the server.
import './dom-setup'
import { readdirSync, readFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { getChampionsPool, getPool, loadChampionsPool, loadPool } from '../src/data/squads'
import { V7_EDITION_CHUNKS, squadIdsAddedInV8 } from '../src/data/squadEditions'
import { dailyDuelDayIndexForDate } from '../src/data/dailyDuels'
import { buildChampionsPool } from '../src/data/championsPool'
import { SQUADS as CHAMPIONS_MODULE } from '../src/data/squadsData.champions'
import { EUROPEAN_LEAGUE_POOLS, EUROPEAN_LEAGUES, isEuropeanLeague } from '../src/data/europeanLeagues'
import { ARGENTINE_LEAGUE_CHAMPIONS } from '../src/data/americasLeagues'
import { SQUADS as ENGLISH_V7 } from '../src/data/squadsData.english.v7'
import { SQUADS as ENGLISH_V8 } from '../src/data/squadsData.english'
import {
  ENGINE_VERSION,
  ENGINE_VERSION_STARTS_AT,
  PREVIOUS_ENGINE_VERSION,
  SUPPORTED_ENGINE_VERSIONS,
  engineVersionAt,
  engineVersionForDailyDay,
} from '../src/engine/engineVersion'
import { dailyChallengeFor } from '../src/engine/daily'
import {
  REPLAY_POOL_CONFIGS,
  replayPoolKey,
  requiredPoolsFor,
  verifyDailyChallengeReplay,
} from '../src/engine/dailyReplay'
import {
  eligibleSlotsFor,
  isDraftDone,
  pickPlayer,
  potPicksFor,
  rerollBudget,
  samePersonInDraft,
  startDraft,
  type DraftState,
} from '../src/engine/draft'
import { FORMATIONS } from '../src/engine/formations'
import { isCupMode, type League } from '../src/engine/sim'
import { mulberry32 } from '../src/engine/rng'
import { liveDraftStarSquadIds } from '../src/multiplayerLiveDraftStars'
import {
  activeEngineVersion,
  dailyEngineVersion,
  noteServerEngineSchedule,
  resetEngineScheduleForTests,
  storedEngineVersion,
} from '../src/engineSchedule'
import { configEngineVersion, engineVersionForNewGame, preloadPoolForConfig } from '../src/gameFlow'
import { defaultMultiplayerGameConfig, deriveMultiplayerDraftSeed, type MultiplayerDraftTraceOp, type MultiplayerPlayer, type MultiplayerRoom } from '../src/multiplayer'
import { loadDraftSnapshot, saveDraftSnapshot } from '../src/persistence'
import type { GameConfig } from '../src/screens/Home'
import { verifyMultiplayerDraftTrace } from '../supabase/functions/_shared/engineBundle.entry'
import { judgeOnRecordedPool, replayPoolContentHash } from '../supabase/functions/_shared/replayPoolHash'
import { playDaily, replayPoolsFor, replayedScoreOf } from './dailyRun'

const STARTS_AT_MS = Date.parse(ENGINE_VERSION_STARTS_AT)
// 23h59 of Sunday 29/11 and 0h01 of Monday 30/11, Brasília (UTC-3).
const AT_2359 = Date.parse('2026-11-30T02:59:00Z')
const AT_0001 = Date.parse('2026-11-30T03:01:00Z')
const DAY_29 = dailyDuelDayIndexForDate('2026-11-29')
const DAY_30 = dailyDuelDayIndexForDate('2026-11-30')
const ROOT = join(process.cwd())

afterEach(() => {
  vi.useRealTimers()
  resetEngineScheduleForTests()
})

function poolIds(pool: { id: string }[]): Set<string> {
  return new Set(pool.map((squad) => squad.id))
}

describe('when engine v8 starts', () => {
  it('starts at 0h (Brasília) of Monday 30 November 2026, the start of season 7', () => {
    expect(ENGINE_VERSION).toBe(8)
    expect(PREVIOUS_ENGINE_VERSION).toBe(7)
    expect(SUPPORTED_ENGINE_VERSIONS).toEqual([7, 8])
    expect(ENGINE_VERSION_STARTS_AT).toBe('2026-11-30T03:00:00Z')
    // The SQL side gives the same moment (supabase/tests/engine-version-guards.sql pins it).
    expect(readFileSync(join(ROOT, 'supabase/tests/engine-version-guards.sql'), 'utf8')).toContain("public.engine_version_starts_at(8) = '2026-11-30T03:00:00Z'::timestamptz")
    expect(engineVersionAt(STARTS_AT_MS - 1)).toBe(7)
    expect(engineVersionAt(STARTS_AT_MS)).toBe(8)
    expect(engineVersionAt(AT_2359)).toBe(7)
    expect(engineVersionAt(AT_0001)).toBe(8)
  })

  it('gives a Daily the version of its day, whenever it is played', () => {
    expect(engineVersionForDailyDay(DAY_29)).toBe(7)
    expect(engineVersionForDailyDay(DAY_30)).toBe(8)
    // The extra slot of the 29th unlocks at 12h of the 29th and is still a v7 Daily after midnight.
    expect(engineVersionForDailyDay(DAY_29 + 1, STARTS_AT_MS + 1)).toBe(7)
  })

  it('takes the moment from the server, only for its own ENGINE_VERSION, with the constant as fallback', () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(AT_0001)
    expect(activeEngineVersion()).toBe(8)
    // The database moved the start a day later: the client follows the server.
    noteServerEngineSchedule({ version: ENGINE_VERSION, startsAt: '2026-12-01T03:00:00Z' })
    expect(activeEngineVersion()).toBe(7)
    expect(dailyEngineVersion(DAY_30)).toBe(7)
    // A schedule of another version (a later build's) says nothing about this one.
    resetEngineScheduleForTests()
    noteServerEngineSchedule({ version: ENGINE_VERSION + 1, startsAt: '2027-01-01T03:00:00Z' })
    noteServerEngineSchedule({ version: ENGINE_VERSION, startsAt: 'garbage' })
    expect(activeEngineVersion()).toBe(8)
    vi.setSystemTime(AT_2359)
    expect(activeEngineVersion()).toBe(7)
  })

  it('reads a save without a stamp as a v7 game', () => {
    expect(storedEngineVersion(undefined)).toBe(7)
    expect(storedEngineVersion(7)).toBe(7)
    expect(storedEngineVersion(8)).toBe(8)
    expect(configEngineVersion({})).toBe(ENGINE_VERSION)
  })
})

describe('the v7 squads, frozen in src/data/v7', () => {
  it('lists every chunk that has frozen files or added squads, and nothing else', () => {
    const frozenDirs = readdirSync(join(ROOT, 'src/data/v7/squads'))
    const added = Object.keys(JSON.parse(readFileSync(join(ROOT, 'src/data/v7/addedInV8.json'), 'utf8')))
    expect([...V7_EDITION_CHUNKS].sort()).toEqual([...new Set([...frozenDirs, ...added])].sort())
    for (const chunk of V7_EDITION_CHUNKS) {
      if (!frozenDirs.includes(chunk)) continue
      for (const file of readdirSync(join(ROOT, 'src/data/v7/squads', chunk)).filter((name: string) => name.endsWith('.json'))) {
        const frozen = JSON.parse(readFileSync(join(ROOT, 'src/data/v7/squads', chunk, file), 'utf8')) as { id: string }
        expect(`${frozen.id}.json`).toBe(file)
        expect(readdirSync(join(ROOT, 'src/data/squads', chunk)), `${chunk}/${file} has no current squad`).toContain(file)
        expect(squadIdsAddedInV8(chunk)).not.toContain(frozen.id)
      }
    }
  })

  // sha256 of every replay pool (league x cup) of the v7 build, every squad field included, taken on
  // main at engine v7 (ef5e093f). The v7 edition of this build must stay byte for byte the same:
  // the v7 rooms, Dailies and saves still open when v8 starts replay against it.
  const V7_POOLS_SHA256 = 'a54092f97548bd0dee963bfbc6dcf95e6e731fbae57a86c66494d923d7b1e280'

  it('plays exactly the pools of the v7 build', async () => {
    const keys = new Map<string, { league: League; isCup: boolean }>()
    for (const configs of Object.values(REPLAY_POOL_CONFIGS)) {
      for (const config of configs) {
        for (const requirement of requiredPoolsFor(config)) keys.set(replayPoolKey(requirement.league, requirement.isCup), requirement)
      }
    }
    const lines: string[] = []
    for (const key of [...keys.keys()].sort()) {
      const { league, isCup } = keys.get(key)!
      // The v7 build had no Bundesliga, Serie A, Ligue 1, MLS, Liga MX, Argentine or Copa
      // Sudamericana pool: those competitions start with v8 (their room groups, multi-<league>, are
      // v8 rooms).
      if (isEuropeanLeague(league) || league === 'mls' || league === 'ligamx' || league === 'argentina' || league === 'sudamericana') continue
      let pool
      if (league === 'champions') {
        await loadChampionsPool(PREVIOUS_ENGINE_VERSION)
        pool = getChampionsPool(PREVIOUS_ENGINE_VERSION)
      } else {
        await loadPool(league, isCup, PREVIOUS_ENGINE_VERSION)
        pool = getPool(league, isCup, PREVIOUS_ENGINE_VERSION)
      }
      lines.push(`${key} ${createHash('sha256').update(JSON.stringify(pool)).digest('hex')}`)
    }
    expect(createHash('sha256').update(lines.join('\n')).digest('hex')).toBe(V7_POOLS_SHA256)
  })

  it('has none of the squads v8 added, and v8 has all of them', async () => {
    const added = V7_EDITION_CHUNKS.flatMap((chunk) => squadIdsAddedInV8(chunk))
    expect(added).toHaveLength(43)
    const v7 = new Set<string>()
    const v8 = new Set<string>()
    for (const [league, isCup] of [['brasileirao', true], ['english', false], ['libertadores', false], ['selecoes', false]] as const) {
      for (const id of poolIds(await loadPool(league, isCup, PREVIOUS_ENGINE_VERSION))) v7.add(id)
      for (const id of poolIds(await loadPool(league, isCup, ENGINE_VERSION))) v8.add(id)
    }
    for (const id of added) {
      expect(v7.has(id), id).toBe(false)
      expect(v8.has(id), id).toBe(true)
    }
    // A chunk v8 did not touch is the same in both versions.
    expect(await loadPool('euro', false, PREVIOUS_ENGINE_VERSION)).toEqual(await loadPool('euro', false, ENGINE_VERSION))
  })

  // The finalists of the 2026 Libertadores (final of 28/11) joined v8 after it started: Palmeiras, the
  // champions, in the Brazilian chunk and Estudiantes de La Plata, the runners-up, in the Libertadores
  // chunk. Each one plays the pools of its chunk and no other, and no v7 pool has them.
  it('plays the 2026 Libertadores finalists in the pools of their chunks, in v8 only', async () => {
    const PALMEIRAS = '2026-palmeiras-lib'
    const ESTUDIANTES = '2026-estudiantes-de-la-plata-lib'
    const requirements = new Map<string, { league: League; isCup: boolean }>()
    for (const configs of Object.values(REPLAY_POOL_CONFIGS)) {
      for (const config of configs) {
        for (const requirement of requiredPoolsFor(config)) requirements.set(replayPoolKey(requirement.league, requirement.isCup), requirement)
      }
    }
    const holders: Record<string, string[]> = { [PALMEIRAS]: [], [ESTUDIANTES]: [] }
    for (const key of [...requirements.keys()].sort()) {
      const { league, isCup } = requirements.get(key)!
      const ids = poolIds(await loadPool(league, isCup, ENGINE_VERSION))
      for (const id of [PALMEIRAS, ESTUDIANTES]) if (ids.has(id)) holders[id].push(key)
      if (isEuropeanLeague(league) || league === 'mls' || league === 'ligamx' || league === 'argentina' || league === 'sudamericana') continue
      const previous = poolIds(await loadPool(league, isCup, PREVIOUS_ENGINE_VERSION))
      for (const id of [PALMEIRAS, ESTUDIANTES]) expect(previous.has(id), `${id} in the v7 pool ${key}`).toBe(false)
    }
    // Brasileirão (league and knockout formats), Copa do Brasil and Libertadores, as every Brazilian
    // Libertadores winner; the Season mode and the Weekend pool read these same pools.
    expect(holders[PALMEIRAS]).toEqual(['brasileirao:base', 'brasileirao:cup', 'libertadores:base'])
    // Libertadores only: the Argentine league pool leaves it out (`leftOut`, src/data/americasLeagues.ts),
    // and the Copa Sudamericana and Club World Cup pools take the squads of their own lists.
    expect(holders[ESTUDIANTES]).toEqual(['libertadores:base'])

    // A classic draft of each competition deals from the whole pool: both are in its decks.
    const decks = (league: League, isCup: boolean) => new Set(
      startDraft(getPool(league, isCup, ENGINE_VERSION), FORMATIONS[0], mulberry32(7)).pots.flat().map((squad) => squad.id),
    )
    expect(decks('brasileirao', false).has(PALMEIRAS)).toBe(true)
    expect(decks('libertadores', false).has(PALMEIRAS)).toBe(true)
    expect(decks('libertadores', false).has(ESTUDIANTES)).toBe(true)
    expect(decks('brasileirao', false).has(ESTUDIANTES)).toBe(false)
  })

  // The Daily of a day whose pool gains the squads (3 December 2026, Brasileirão): a run played before
  // the upload of the replay pools and judged after it. The server recorded the pool of the day at its
  // first replay (daily_replay_pool_hashes), so the replay on the new pool proves nothing against the
  // run: it is indeterminate, accepted with verified = null, never verified = false.
  it('never judges a v8 Daily played before the finalists joined its pool as a fake', async () => {
    const FINALISTS = ['2026-palmeiras-lib', '2026-estudiantes-de-la-plata-lib']
    const challenge = dailyChallengeFor('br', dailyDuelDayIndexForDate('2026-12-03'))
    expect(challenge).toMatchObject({ league: 'brasileirao', mode: 'roundRobin' })
    const after = await replayPoolsFor(challenge, ENGINE_VERSION)
    const before: typeof after = {
      engineVersion: ENGINE_VERSION,
      pool: (league, isCup) => after.pool(league, isCup).filter((squad) => !FINALISTS.includes(squad.id)),
    }
    const { trace } = playDaily(challenge, before.pool('brasileirao', false), ENGINE_VERSION)
    const row = {
      challenge_date: '2026-12-03',
      challenge_key: `2026-12-03:${challenge.group}`,
      pool: challenge.group,
      daily_number: challenge.number,
      league: challenge.league,
      mode: challenge.mode,
      duelSide: trace.u,
      created_at: '2026-12-03T12:00:00.000Z',
    }
    const score = await replayedScoreOf(row, trace, before)
    // On the pool it was played on, the run is verified.
    expect(await verifyDailyChallengeReplay({ ...row, ...score }, trace, { paidEntitled: false }, before)).toEqual({ status: 'match', score })
    // On the new pool the same trace is another draft...
    const replayed = await verifyDailyChallengeReplay({ ...row, ...score }, trace, { paidEntitled: false }, after)
    expect(replayed.status).toBe('mismatch')
    // ...which the server does not hold against the run: the day started on another pool.
    const hashOf = (pools: typeof after) => replayPoolContentHash({
      'brasileirao:base': pools.pool('brasileirao', false), 'brasileirao:cup': pools.pool('brasileirao', true),
    })
    const [startHash, usedHash] = [await hashOf(before), await hashOf(after)]
    expect(startHash).not.toBe(usedHash)
    const judged = judgeOnRecordedPool(replayed, startHash, usedHash)
    expect(judged.status).toBe('indeterminate')
    expect('reason' in judged ? judged.reason : undefined).toMatch(/^replay-pool-changed:/)
    // A day with no recorded pool (the record failed) is not judged either.
    expect(judgeOnRecordedPool(replayed, null, usedHash).status).toBe('indeterminate')
  })

  // v8 corrected the spelling of Luiz Benedetti in the Palmeiras of the Brasileirão 2026 pool after
  // it started. The v7 pool keeps the squad as v7 played it, in the same place of the pool (this
  // chunk is ordered by club).
  it('keeps the v7 Palmeiras of the Brasileirão 2026 pool, whose spelling of Luiz Benedetti v8 corrects', async () => {
    const v7 = await loadPool('brasileirao2026', false, PREVIOUS_ENGINE_VERSION)
    const v8 = await loadPool('brasileirao2026', false, ENGINE_VERSION)
    expect(v7.map((squad) => squad.id)).toEqual(v8.map((squad) => squad.id))
    const names = (pool: typeof v8) => pool.find((squad) => squad.id === '2026-palmeiras')!.players.map((player) => player.name)
    expect(names(v7)).toContain('Luis Benedetti')
    expect(names(v7)).not.toContain('Luiz Benedetti')
    expect(names(v8)).toEqual(names(v7).map((name) => (name === 'Luis Benedetti' ? 'Luiz Benedetti' : name)))
    for (const squad of v8) {
      if (squad.id !== '2026-palmeiras') expect(v7.find((candidate) => candidate.id === squad.id), squad.id).toBe(squad)
    }
  })

  it('keeps the v7 titles until v8 starts', () => {
    const title = (squads: typeof ENGLISH_V7, id: string) => squads.find((squad) => squad.id === id)?.title
    expect(title(ENGLISH_V7, '1995-man-united')).toMatchObject({ pt: 'Vice-campeão da Premier League 1995' })
    expect(title(ENGLISH_V8, '1995-man-united')).toMatchObject({ pt: 'Vice da Premier League 1995' })
  })

  it('keeps the v7 Rotherham 2013 of the FA Cup pool, whose five players from other seasons v8 corrects', async () => {
    // v7 listed five players who were not in the 2012-13 squad: Daniel Burn (at Yeovil that season),
    // Tom Newey (released in May 2012), and Adam Collin, James Tavernier and Rob Milsom (who arrived
    // for 2013-14). v8 has a player of that campaign in each slot, with the same rating; the v7 squad
    // stays as it was played.
    const CORRECTED: Record<string, string> = {
      'Adam Collin': 'Andy Warrington',
      'Tom Newey': 'Liam Ridehalgh',
      'James Tavernier': 'Mark Bradley',
      'Rob Milsom': 'Dale Tonge',
      'Daniel Burn': 'Johnny Mullins',
    }
    const players = async (engineVersion: number) => (await loadPool('english', true, engineVersion))
      .find((squad) => squad.id === '2013-rotherham-united')!.players
    const v7 = await players(PREVIOUS_ENGINE_VERSION)
    const v8 = await players(ENGINE_VERSION)
    const v7Names = v7.map((player) => player.name)
    const v8Names = v8.map((player) => player.name)
    for (const [wrong, real] of Object.entries(CORRECTED)) {
      expect(v7Names).toContain(wrong)
      expect(v7Names).not.toContain(real)
      expect(v8Names).toContain(real)
      expect(v8Names).not.toContain(wrong)
    }
    expect(v7Names.map((name) => CORRECTED[name] ?? name)).toEqual(v8Names)
    expect(v8.map((player) => player.overall)).toEqual(v7.map((player) => player.overall))
    expect(v8.filter((player) => player.pos.includes('GOL')).map((player) => player.name)).toEqual(['Andy Warrington'])
    const cover = (pos: string) => v8.filter((player) => (player.pos as string[]).includes(pos)).length
    expect([cover('LD'), cover('LE'), cover('VOL')]).toEqual([2, 2, 3])
  })

  it('keeps the v7 Champions fixes of Arsenal 2026, which v8 replaces by the English squad', () => {
    const player = (pool: ReturnType<typeof buildChampionsPool>) => pool
      .find((squad) => squad.year === 2026 && squad.club === 'Arsenal')?.players
      .find((candidate) => candidate.name.toLowerCase().includes('lewis-skelly') || candidate.name.toLowerCase().includes('lewis skelly'))
    const v7 = player(buildChampionsPool(CHAMPIONS_MODULE, ENGLISH_V7, PREVIOUS_ENGINE_VERSION))
    expect(v7).toMatchObject({ overall: 81, pos: ['LE', 'VOL'] })
    const v8 = player(buildChampionsPool(CHAMPIONS_MODULE, ENGLISH_V8, ENGINE_VERSION))
    expect(v8).toBeDefined()
    expect(v8).not.toMatchObject({ overall: 81, pos: ['LE', 'VOL'] })
  })

  it('drafts v7 with the v7 identity map: one Danilo per team as in v7, the v8 homonyms from v8 on', () => {
    const brazil = { name: 'Danilo', squadId: '2026-brazil' }
    const botafogo = { name: 'Danilo', squadId: '2026-botafogo' }
    // v7 had no group for these three squads, so the same name blocked the pick.
    expect(samePersonInDraft(brazil, botafogo, PREVIOUS_ENGINE_VERSION)).toBe(true)
    expect(samePersonInDraft(brazil, botafogo, ENGINE_VERSION)).toBe(false)
  })

  it('keeps the v7 FA Cup lower-division squads, whose players from other seasons v8 corrects', async () => {
    // The audit of the englishcup chunk (t_361fa7de) found players who were not at the club in that
    // season. v8 puts a player of that campaign in each slot, with the slot's rating; v7 keeps the
    // squads as they were played. The three worst squads had five wrong players each.
    const CORRECTED: Record<string, Record<string, string>> = {
      '2014-scunthorpe-united': {
        'Connor Jennings': 'Terry Hawkridge',
        'Bobby Grant': 'Dave Syers',
        'Marcus Maddison': 'Gary McSheffrey',
        'Karl Hawley': 'Paddy Madden',
        'Lee Thompson': 'Sean McAllister',
      },
      '2015-barnet': {
        'Jack Taylor': 'Jack Saville',
        'Joe Devera': 'David Stephens',
        'Sam Cox': 'Luisma',
        'Aaron McLean': 'Charlie MacDonald',
        'Jamie Stephens': 'Raphael Spiegel',
      },
      '2013-doncaster-rovers': {
        'Ross Turnbull': 'Gary Woods',
        'Luke McCullough': 'Jamie McCombe',
        'George Friend': 'Tommy Spurr',
        'James Baxendale': 'Dave Syers',
        'Mark Duffy': 'Paul Keegan',
      },
    }
    const englishcup = async (engineVersion: number) => (await loadPool('english', true, engineVersion))
      .filter((squad) => squad.cupOnly)
    const v7 = await englishcup(PREVIOUS_ENGINE_VERSION)
    const v8 = await englishcup(ENGINE_VERSION)
    expect(v8.map((squad) => squad.id)).toEqual(v7.map((squad) => squad.id))
    for (const [id, corrected] of Object.entries(CORRECTED)) {
      const v7Names = v7.find((squad) => squad.id === id)!.players.map((player) => player.name)
      const v8Names = v8.find((squad) => squad.id === id)!.players.map((player) => player.name)
      expect(v7Names.map((name) => corrected[name] ?? name), id).toEqual(v8Names)
    }
    // Every slot keeps its rating, so no squad gets stronger or weaker.
    for (const squad of v8) {
      const before = v7.find((candidate) => candidate.id === squad.id)!
      expect(squad.players.map((player) => player.overall), squad.id).toEqual(before.players.map((player) => player.overall))
    }
    // The club's top scorer of the season is flagged from v8 on.
    const scorers = (pool: typeof v8, id: string) => pool.find((squad) => squad.id === id)!.players
      .filter((player) => player.facts.artilheiro).map((player) => player.name)
    expect(scorers(v7, '2014-scunthorpe-united')).toEqual([])
    expect(scorers(v8, '2014-scunthorpe-united')).toEqual(['Sam Winnall'])
    expect(scorers(v8, '2015-barnet')).toEqual(['John Akinde'])
    expect(scorers(v8, '2013-doncaster-rovers')).toEqual(['Billy Paynter'])
  })

  it('deals the live draft stars of the room version', () => {
    expect(liveDraftStarSquadIds(PREVIOUS_ENGINE_VERSION)).toHaveLength(244)
    expect(liveDraftStarSquadIds(ENGINE_VERSION)).toHaveLength(264)
    // The v7 deck has none of the stars v8 added: six squads of the phase 1 activation, the Palmeiras
    // of the 2026 Libertadores, 33 league champions of the Bundesliga, Serie A and Ligue 1 chunks, which
    // join the Champions pool in v8, and six Argentine league champions, which join the Libertadores
    // pool in v8.
    const added = liveDraftStarSquadIds(ENGINE_VERSION).filter((id) => !liveDraftStarSquadIds(PREVIOUS_ENGINE_VERSION).includes(id))
    const leagueChampions = new Set<string>(EUROPEAN_LEAGUES.flatMap((league) => EUROPEAN_LEAGUE_POOLS[league].champions))
    const argentineChampions = new Set<string>(ARGENTINE_LEAGUE_CHAMPIONS)
    expect(added.filter((id) => argentineChampions.has(id)).sort()).toEqual([
      '1999-boca-juniors', '2002-river-plate', '2003-river-plate', '2015-boca-juniors', '2022-boca-juniors', '2026-boca-juniors',
    ])
    expect(added.filter((id) => !leagueChampions.has(id) && !argentineChampions.has(id)).sort()).toEqual([
      '2025-liverpool', '2026-argentina-wc', '2026-arsenal', '2026-england-wc', '2026-man-city', '2026-palmeiras-lib',
      '2026-spain-wc',
    ])
    expect(added.filter((id) => leagueChampions.has(id))).toHaveLength(33)
    expect(liveDraftStarSquadIds(undefined)).toBe(liveDraftStarSquadIds(ENGINE_VERSION))
  })
})

describe('a Daily started at 23h59 of the 29th and finished at 0h01 of the 30th', () => {
  it('is a v7 run from start to end, and only the v7 pool verifies it', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(AT_2359)
    const challenge = dailyChallengeFor('br', DAY_29)
    const cfg: GameConfig = {
      league: challenge.league, mode: challenge.mode, formationId: challenge.formationId, style: challenge.style,
      teamName: 'Virada', encyclopedia: false, manager: false, stars: challenge.stars, seed: challenge.seed,
      daily: challenge.number, dailyAttempt: 1,
    }
    // The run starts at 23h59 and the app stamps the version of the day on its config.
    const engineVersion = engineVersionForNewGame(cfg)
    expect(engineVersion).toBe(7)
    const isCup = challenge.mode === 'season' ? false : isCupMode(challenge.mode)
    const pool = await loadPool(challenge.league, isCup, engineVersion)
    const { trace } = playDaily(challenge, pool, engineVersion)

    // Midnight passes. The run ends and is sent at 0h01 with the version of its config.
    vi.setSystemTime(AT_0001)
    expect(activeEngineVersion()).toBe(8)
    expect(configEngineVersion({ ...cfg, engineVersion })).toBe(7)
    // The server judges a Daily on the version of its day.
    expect(engineVersionForDailyDay(DAY_29)).toBe(7)
    const row = {
      challenge_date: '2026-11-29',
      challenge_key: `2026-11-29:${challenge.group}`,
      pool: challenge.group,
      daily_number: challenge.number,
      league: challenge.league,
      mode: challenge.mode,
      duelSide: trace.u,
      created_at: new Date(AT_0001).toISOString(),
    }
    const score = await replayedScoreOf(row, trace, await replayPoolsFor(challenge, 7))
    const v7 = await verifyDailyChallengeReplay({ ...row, ...score }, trace, { paidEntitled: false }, await replayPoolsFor(challenge, 7))
    expect(v7).toEqual({ status: 'match', score })
    // The same trace on the v8 pool is another draft: had the run switched to v8 at midnight, the
    // server could not have verified it (the reason the version belongs to the day).
    const v8 = await verifyDailyChallengeReplay({ ...row, ...score }, trace, { paidEntitled: false }, await replayPoolsFor(challenge, 8))
    expect(v8.status).not.toBe('match')
  })

  it('the Daily of the 30th, started at 0h01, plays v8', () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(AT_0001)
    const challenge = dailyChallengeFor('br', DAY_30)
    expect(engineVersionForNewGame({
      league: challenge.league, mode: challenge.mode, formationId: challenge.formationId, style: challenge.style,
      teamName: 'Virada', encyclopedia: false, manager: false, stars: challenge.stars, seed: challenge.seed,
      daily: challenge.number, dailyAttempt: 1,
    })).toBe(8)
  })
})

describe('a solo game started at 23h59 and resumed at 0h01', () => {
  beforeEach(() => localStorage.clear())

  it('keeps v7: the saved draft says so, and old saves without a stamp are v7', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(AT_2359)
    const config: GameConfig = {
      league: 'libertadores', mode: 'libertadores', formationId: '4-3-3', style: 'balanced',
      teamName: 'Virada', encyclopedia: false, manager: false, stars: false, seed: 1234,
    }
    const engineVersion = engineVersionForNewGame(config)
    expect(engineVersion).toBe(7)
    const pool = await loadPool('libertadores', false, engineVersion)
    const draft = startDraft(pool, FORMATIONS[0], mulberry32(1234), 3, false, potPicksFor('libertadores'), 0, engineVersion)
    saveDraftSnapshot({ config: { ...config, engineVersion }, draft, rosterDraft: null })

    vi.setSystemTime(AT_0001)
    const restored = loadDraftSnapshot()!
    expect(restored.config.engineVersion).toBe(7)
    expect(restored.draft?.engineVersion).toBe(7)
    await preloadPoolForConfig(restored.config)
    const v7Libertadores = poolIds(getPool('libertadores', false, configEngineVersion(restored.config)))
    for (const id of squadIdsAddedInV8('libertadores')) expect(v7Libertadores.has(id)).toBe(false)

    // A draft saved by the v7 build: no stamp anywhere. It loads as a v7 game.
    const legacyDraft: Partial<DraftState> = { ...draft }
    delete legacyDraft.engineVersion
    saveDraftSnapshot({ config, draft: legacyDraft as DraftState, rosterDraft: null })
    const legacy = loadDraftSnapshot()!
    expect(legacy.config.engineVersion).toBe(7)
    expect(legacy.draft?.engineVersion).toBe(7)
  })
})

describe('a room created at 23h59 (Liga FDS, Arena) and drafted at 0h01', () => {
  it('drafts on the v7 pool and the server verifies it on the v7 pool', async () => {
    const createdAt = '2026-11-30T02:59:00.000Z'
    const room: MultiplayerRoom = {
      id: 'room-virada', code: 'VIRADA', visibility: 'private',
      competition: 'libertadores', league: 'libertadores', mode: 'libertadores',
      capacity: 8, status: 'drafting', seed: 20261129, host_player_id: 'player-1',
      current_round: 0, live_state: null, settings: {}, engine_version: PREVIOUS_ENGINE_VERSION,
      created_at: createdAt, updated_at: createdAt, started_at: createdAt,
    }
    const player: MultiplayerPlayer = {
      id: 'player-1', room_id: room.id, slot_number: 1, display_name: 'Virada', user_key: null,
      formation_id: '4-3-3', draft_status: 'drafting', picks_count: 0,
      average: null, xi: null, confirmed_at: null, joined_at: createdAt, last_seen_at: createdAt,
    }
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(AT_0001)
    // At 0h01 the client drafts the room on the room's version, not on the one live now.
    const cfg = defaultMultiplayerGameConfig(room, player, deriveMultiplayerDraftSeed(room.seed, player.slot_number))
    expect(activeEngineVersion()).toBe(ENGINE_VERSION)
    expect(configEngineVersion(cfg)).toBe(PREVIOUS_ENGINE_VERSION)
    const pool = await loadPool('libertadores', false, configEngineVersion(cfg))
    const formation = FORMATIONS.find((item) => item.id === player.formation_id)!
    const budget = rerollBudget(false, true)
    let draft = startDraft(pool, formation, mulberry32(deriveMultiplayerDraftSeed(room.seed, player.slot_number)),
      budget.total, false, potPicksFor(room.mode), budget.adGated, configEngineVersion(cfg))
    const ops: MultiplayerDraftTraceOp[] = []
    while (!isDraftDone(draft)) {
      const option = draft.current.players
        .map((candidate, index) => ({ candidate, index, slots: eligibleSlotsFor(candidate, draft) }))
        .find((entry) => entry.slots.length > 0)
      if (!option) throw new Error('The draft has no eligible player.')
      ops.push(['p', option.index, option.slots[0]])
      draft = pickPlayer(draft, option.candidate, option.slots[0])
    }
    const xi = draft.picks.map((pick, index) => ({ pos: formation.slots[index].pos, name: pick!.name, overall: pick!.overall }))
    const pools = async (engineVersion: number) => ({
      engineVersion, pool: 'multi-libertadores',
      pools: { 'libertadores:base': await loadPool('libertadores', false, engineVersion) },
    })
    // The server fetches the pool of the room's version and verifies the draft on it.
    expect(verifyMultiplayerDraftTrace(room, player, ops, xi, true, await pools(PREVIOUS_ENGINE_VERSION))).toEqual({ status: 'match', xi })
    // A pool of another version than the room's never judges it: fail open, no rejection.
    expect(verifyMultiplayerDraftTrace(room, player, ops, xi, true, await pools(ENGINE_VERSION)))
      .toEqual({ status: 'indeterminate', reason: 'pool-engine-version' })
  })
})
