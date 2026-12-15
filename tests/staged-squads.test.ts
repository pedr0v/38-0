// Staged squads (data-staging/, see its README): the validator over the real directory, every rule
// of the validator over a fixture repository, the proof that nothing staged can ship, and the
// activation script.
//
// The fixture repository is tests/fixtures/staged-squads/root: a valid one. Each failing case
// copies it to a temp directory, breaks ONE thing and expects exactly the problems that follow
// from it, so a rule that goes silent or starts firing elsewhere fails here.
// Its clubs and players are fake on purpose. They are test data and must never leave tests/fixtures/.

import { spawnSync } from 'node:child_process'
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import ts from 'typescript'
import { build } from 'vite'
import { afterAll, describe, expect, it } from 'vitest'
import { activateStagedSquads, followUpSteps, planActivation } from '../scripts/activate-staged-squads.mjs'
import { computeEngineFingerprint, engineFingerprintInputs } from '../scripts/engineFingerprint.mjs'
import {
  checkStagedSquads,
  findDuplicateNames,
  findStaleIdentityRefs,
  formatIdentityRefs,
  formatProblems,
  formatSummary,
  identityKey,
  normalizeName,
  parseChampionsSquads,
  parseSquadTypes,
  parseStringUnion,
  ratingRange,
  readActiveSquads,
  readIdentityMaps,
  scanChampionsIds,
  top11Mean,
  validateProvenance,
  validateStagedSquads,
} from '../scripts/stagedSquads.mjs'
import { spawnTimeoutMs } from './spawn-timeout'

interface Problem { chunk: string | null; id: string | null; rule: string; message: string }
interface PoolSummary { chunk: string; squads: number; replacements: number }
interface Report { problems: Problem[]; identityRefs: Problem[]; pools: PoolSummary[]; active: { chunks: number; squads: number } }
type Homonyms = Record<string, string[][]>
type Aliases = Record<string, Record<string, { name: string; squadId: string }>>
interface FixturePlayer { name: string; pos: string[]; overall: unknown; facts: Record<string, unknown> }
interface FixtureSquad {
  id: string
  year: number
  titleType: string
  league?: string
  title: Record<string, string> | string
  curiosity: Record<string, string> | string
  colors: Record<string, string>
  players: FixturePlayer[]
}
interface SourcePlayer { name: string; coarse: string }
interface SourceRoster { id: string; year: number; players: SourcePlayer[] }
type Rosters = Record<string, SourceRoster>
interface Provenance { squads: Record<string, Record<string, unknown>> }
type Manifest = Record<string, unknown>
type Expected = [where: string, rule: string, message: RegExp]

const REPO_ROOT = resolve(import.meta.dirname, '..')
const REAL_TYPES = join(REPO_ROOT, 'src/data/types.ts')
const FIXTURE_ROOT = join(REPO_ROOT, 'tests/fixtures/staged-squads/root')
const ACTIVATE_SCRIPT = join(REPO_ROOT, 'scripts/activate-staged-squads.mjs')

const LIGA = 'data-staging/fixtureliga'
const UNITED = `${LIGA}/2001-fixture-united.json`
const ATHLETIC = `${LIGA}/2002-fixture-athletic.json`
const LIGA_POOL = `${LIGA}/pool.json`
const LIGA_ROSTERS = 'data-sources/fixtureliga/rosters.json'
const LIGA_PROVENANCE = 'data-sources/fixtureliga/provenance.json'
const LIGA_OVERRIDES = 'data-sources/fixtureliga/name-overrides.json'
const ALBION = 'data-staging/english/1970-fixture-albion.json'
const ENGLISH_POOL = 'data-staging/english/pool.json'
const ENGLISH_ROSTERS = 'data-sources/english/rosters.json'
const LIVE_ALBION = 'src/data/squads/english/1970-fixture-albion.json'
const HOMONYMS = 'src/data/homonyms.json'
const ALIASES = 'src/data/playerAliases.json'
const AT_UNITED = 'fixtureliga/2001-fixture-united'
const AT_ATHLETIC = 'fixtureliga/2002-fixture-athletic'
const AT_ALBION = 'english/1970-fixture-albion'

const temps: string[] = []
afterAll(() => {
  for (const dir of temps) rmSync(dir, { recursive: true, force: true })
})

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'staged-squads-'))
  temps.push(dir)
  return dir
}

// A private copy of the fixture repository, with the real src/data/types.ts in it.
function fixtureCopy(): string {
  const root = tempDir()
  cpSync(FIXTURE_ROOT, root, { recursive: true })
  cpSync(REAL_TYPES, join(root, 'src/data/types.ts'))
  return root
}

function readJson<T>(root: string, file: string): T {
  return JSON.parse(readFileSync(join(root, file), 'utf8')) as T
}

function writeJson(root: string, file: string, value: unknown) {
  mkdirSync(dirname(join(root, file)), { recursive: true })
  writeFileSync(join(root, file), `${JSON.stringify(value, null, 2)}\n`)
}

function edit<T>(root: string, file: string, change: (value: T) => void) {
  const value = readJson<T>(root, file)
  change(value)
  writeJson(root, file, value)
}

const editSquad = (file: string, change: (squad: FixtureSquad) => void) => (root: string) => edit(root, file, change)

// Gives a staged fixtureliga squad another id, in the squad file and in its sources.
function restage(from: string, to: string) {
  return (root: string) => {
    const squad = readJson<FixtureSquad>(root, `${LIGA}/${from}.json`)
    const year = /^\d{4}-/.test(to) ? Number(to.slice(0, 4)) : squad.year
    rmSync(join(root, `${LIGA}/${from}.json`))
    writeJson(root, `${LIGA}/${to}.json`, { ...squad, id: to, year })
    edit<Rosters>(root, LIGA_ROSTERS, (rosters) => {
      rosters[to] = { ...rosters[from], id: to, year }
      delete rosters[from]
    })
    edit<Provenance>(root, LIGA_PROVENANCE, (provenance) => {
      provenance.squads[to] = provenance.squads[from]
      delete provenance.squads[from]
    })
  }
}

function problemsAfter(...changes: ((root: string) => void)[]): Problem[] {
  const root = fixtureCopy()
  for (const change of changes) change(root)
  return validateStagedSquads({ root }) as Problem[]
}

function reportAfter(...changes: ((root: string) => void)[]): Report {
  const root = fixtureCopy()
  for (const change of changes) change(root)
  return checkStagedSquads({ root }) as Report
}

// Takes players out of the staged squad that replaces the live Albion.
const albionWithout = (...names: string[]) => editSquad(ALBION, (squad) => {
  squad.players = squad.players.filter((player) => !names.includes(player.name))
})

// Exactly these problems, in this order: nothing missing and nothing extra.
function expectProblems(problems: Problem[], expected: Expected[]) {
  expect(problems.map((problem) => [`${problem.chunk}/${problem.id}`, problem.rule]), formatProblems(problems))
    .toEqual(expected.map(([where, rule]) => [where, rule]))
  expected.forEach(([, , message], index) => expect(problems[index].message).toMatch(message))
}

function listFiles(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name)
    if (entry.isDirectory()) listFiles(path, out)
    else out.push(path)
  }
  return out.sort()
}

function snapshot(root: string): Record<string, string> {
  return Object.fromEntries(listFiles(root).map((file) => [file.slice(root.length + 1), readFileSync(file, 'utf8')]))
}

describe('data-staging/ of the repository', () => {
  // Skipped in the public repository: it reads the private source corpus (data-sources/ or data-staging/).
  it.skip('passes the validator, and says how much it checked', () => {
    const dir = join(REPO_ROOT, 'data-staging')
    expect(statSync(dir).isDirectory(), 'data-staging/ is missing').toBe(true)
    expect(readdirSync(dir)).toContain('README.md')

    const report = checkStagedSquads({ root: REPO_ROOT }) as Report
    console.info(formatSummary(report))

    expect(report.problems, `\n${formatProblems(report.problems)}\n`).toEqual([])
    // The pools it reports are the directories that are there: an unread pool cannot pass as "0 pools".
    const chunks = readdirSync(dir, { withFileTypes: true }).filter((entry) => entry.isDirectory()).map((entry) => entry.name).sort()
    expect(report.pools.map((pool) => pool.chunk)).toEqual(chunks)
    for (const pool of report.pools) expect(pool.squads, pool.chunk).toBeGreaterThan(0)
    // And it compared them with the live game: every JSON chunk plus champions.
    expect(report.active.chunks).toBe(readdirSync(join(REPO_ROOT, 'src/data/squads')).length + 1)
    expect(report.active.squads).toBeGreaterThan(1200)
  })

  // Skipped in the public repository: it reads the private source corpus (data-sources/ or data-staging/).
  it.skip('holds only JSON and Markdown, so tsc and ESLint have nothing to read there', () => {
    const files = listFiles(join(REPO_ROOT, 'data-staging')).map((file) => file.slice(REPO_ROOT.length + 1))
    expect(files).toContain('data-staging/README.md')
    expect(files.filter((file) => !/\.(?:json|md)$/.test(file) && !/\/\.(?:gitkeep|DS_Store)$/.test(file))).toEqual([])
  })

  it('reports a missing directory instead of passing with nothing to check', () => {
    expectProblems(problemsAfter((root) => rmSync(join(root, 'data-staging'), { recursive: true })), [
      ['null/null', 'layout', /data-staging\/ is missing/],
    ])
    expectProblems(problemsAfter((root) => {
      rmSync(join(root, 'data-staging'), { recursive: true })
      writeFileSync(join(root, 'data-staging'), 'not a directory')
    }), [['null/null', 'layout', /is not a directory/]])
  })

  it('reports a pool directory it cannot read', () => {
    const root = fixtureCopy()
    chmodSync(join(root, LIGA), 0o000)
    try {
      // Root reads anything; there the case cannot be built.
      if (process.getuid?.() === 0) return
      expectProblems(validateStagedSquads({ root }) as Problem[], [['fixtureliga/null', 'layout', /cannot read data-staging\/fixtureliga\//]])
    } finally {
      chmodSync(join(root, LIGA), 0o755)
    }
  })

  it('reports what it cannot read of the live game instead of skipping the comparison', () => {
    const root = fixtureCopy()
    expectProblems(validateStagedSquads({ root, typesPath: join(root, 'nowhere/types.ts') }) as Problem[], [
      ['null/null', 'layout', /cannot read the squad types/],
    ])
    expectProblems(problemsAfter((copy) => writeFileSync(join(copy, 'src/data/types.ts'), "export type Pos = 'GOL' | string\n")), [
      ['null/null', 'layout', /type Pos is not a plain union of string literals/],
    ])
    // The champions module in another format: the id scan finds nothing and says so.
    expectProblems(problemsAfter((copy) => {
      const file = join(copy, 'src/data/squadsData.champions.ts')
      writeFileSync(file, `export const SQUADS = ${JSON.stringify(parseChampionsSquads(readFileSync(file, 'utf8')))}\n`)
    }), [['null/null', 'layout', /no squad id found in src\/data\/squadsData\.champions\.ts/]])
    expectProblems(problemsAfter((copy) => rmSync(join(copy, 'src/data/squadsData.champions.ts'))), [
      ['null/null', 'layout', /cannot read the live squads/],
    ])
    // The draft identity maps: a missing or reshaped one is not "no reference to check".
    for (const file of [HOMONYMS, ALIASES]) {
      expectProblems(problemsAfter((copy) => rmSync(join(copy, file))), [['null/null', 'layout', /cannot read the draft identity maps/]])
    }
    expectProblems(problemsAfter((copy) => writeJson(copy, HOMONYMS, { 'fixture player 14': ['1970-fixture-albion'] })), [
      ['null/null', 'layout', /src\/data\/homonyms\.json must be \{ "<name>": \[\["<squadId>"/],
    ])
    expectProblems(problemsAfter((copy) => writeJson(copy, ALIASES, { '1970-fixture-albion': { 'fixture player 13': 'Fixture Player 12' } })), [
      ['null/null', 'layout', /src\/data\/playerAliases\.json must be \{ "<squadId>": \{ "<name>": \{ "name", "squadId" \} \} \}/],
    ])
  })
})

describe('what the validator reads from the game', () => {
  const typesSource = readFileSync(REAL_TYPES, 'utf8')

  // The TypeScript compiler's own reading of the same union, to check the text reader against.
  function unionByCompiler(name: string): string[] {
    const file = ts.createSourceFile('types.ts', typesSource, ts.ScriptTarget.Latest, true)
    const alias = file.statements.find((node): node is ts.TypeAliasDeclaration => ts.isTypeAliasDeclaration(node) && node.name.text === name)
    if (!alias || !ts.isUnionTypeNode(alias.type)) throw new Error(`${name} is not a union`)
    return alias.type.types.map((member) => {
      if (!ts.isLiteralTypeNode(member) || !ts.isStringLiteral(member.literal)) throw new Error(`${name} has a non-literal member`)
      return member.literal.text
    })
  }

  it.each(['Pos', 'TitleType', 'Role', 'NationalTeamStatus', 'League'])('reads the %s union of src/data/types.ts as the compiler does', (name) => {
    const members = parseStringUnion(typesSource, name) as string[]
    expect(members).toEqual(unionByCompiler(name))
    expect(members.length).toBeGreaterThan(2)
  })

  it('knows the members the rules depend on, and refuses a type that is not a string union', () => {
    const types = parseSquadTypes(typesSource) as { pos: string[]; titleTypes: string[]; leagues: string[]; defaultLeague: string }
    expect(types.pos).toContain('GOL')
    expect(types.titleTypes).toEqual(expect.arrayContaining(['league', 'facup', 'champions']))
    expect(types.leagues).toContain('english')
    expect(types.defaultLeague).toBe('brasileirao')
    expect(() => parseStringUnion(typesSource, 'LocalizedText')).toThrow(/not a plain union/)
    expect(() => parseStringUnion(typesSource, 'Squad')).toThrow(/not found/)
    expect(() => parseStringUnion("export type A = 'x' | 'x'\n", 'A')).toThrow(/repeats/)
    expect(parseStringUnion("export type A =\n  | 'x' // first\n  | 'y'\n\nexport type B = 'z'\n", 'A')).toEqual(['x', 'y'])
  })

  it('finds by text scan the same champions ids as the squads of the module', () => {
    const source = readFileSync(join(REPO_ROOT, 'src/data/squadsData.champions.ts'), 'utf8')
    const scanned = scanChampionsIds(source) as string[]
    const squads = parseChampionsSquads(source) as { id: string }[]
    expect(scanned.length).toBeGreaterThan(150)
    expect(scanned).toHaveLength(squads.length)
    expect(scanned).toEqual(squads.map((squad) => squad.id))
    expect(new Set(scanned).size).toBe(scanned.length)
    expect(() => scanChampionsIds('export const SQUADS = []\n')).toThrow(/no squad id found/)
  })

  it('measures the rating range of a live chunk the way rule 6 uses it', () => {
    const live = (name: string) => readJson<FixtureSquad>(FIXTURE_ROOT, `src/data/squads/english/${name}.json`)
    const squads = ['1970-fixture-albion', '1971-fixture-borough', '1972-fixture-county'].map(live)
    expect(ratingRange(squads)).toEqual({ min: 70, max: 80 })
    expect(top11Mean(readJson<FixtureSquad>(FIXTURE_ROOT, UNITED).players)).toBeCloseTo(833 / 11, 10)
    // Only the 11 highest count, and a squad that cannot be measured has no mean.
    expect(top11Mean([...Array.from({ length: 11 }, () => ({ overall: 80 })), { overall: 40 }])).toBe(80)
    expect(top11Mean([{ overall: 80 }, { overall: '80' }])).toBeNull()
    expect(ratingRange([])).toBeNull()
  })
})

describe('a valid staged pool', () => {
  it('passes: a new chunk and a live chunk, straight from the fixture repository', () => {
    const report = checkStagedSquads({ root: FIXTURE_ROOT, typesPath: REAL_TYPES }) as Report
    expect(report.problems, `\n${formatProblems(report.problems)}\n`).toEqual([])
    expect(report.pools).toEqual([
      { chunk: 'english', squads: 2, replacements: 1 },
      { chunk: 'fixtureliga', squads: 2, replacements: 0 },
    ])
    expect(report.active).toEqual({ chunks: 3, squads: 5 })
    expect(formatSummary(report)).toBe(
      'data-staging: checked 2 pool(s), 4 squad(s) (english: 2, fixtureliga: 2), 1 replacement(s), against 5 live squad ids in 3 chunks: 0 problem(s)',
    )
    expect(problemsAfter()).toEqual([])
  })

  it('accepts a league that is not in the League union yet when the chunk is new', () => {
    const types = parseSquadTypes(readFileSync(REAL_TYPES, 'utf8')) as { leagues: string[] }
    expect(types.leagues).not.toContain('fixtureliga')
    expect(readJson<Manifest>(FIXTURE_ROOT, LIGA_POOL).league).toBe('fixtureliga')
    expect(existsSync(join(FIXTURE_ROOT, 'src/data/squads/fixtureliga'))).toBe(false)
  })

  it('accepts the same id in the same live chunk as a replacement of that squad', () => {
    expect(readJson<FixtureSquad>(FIXTURE_ROOT, ALBION).id).toBe(readJson<FixtureSquad>(FIXTURE_ROOT, LIVE_ALBION).id)
    const report = checkStagedSquads({ root: FIXTURE_ROOT, typesPath: REAL_TYPES }) as Report
    expect(report.pools.find((pool) => pool.chunk === 'english')?.replacements).toBe(1)
    expect(report.problems.filter((problem) => problem.rule === 'id-unique')).toEqual([])
  })
})

describe('rule 1: schema', () => {
  it.each<[string, (squad: FixtureSquad) => void, RegExp]>([
    ['a curiosity without a language', (squad) => { delete (squad.curiosity as Record<string, string>).es }, /curiosity\.es is missing or empty/],
    ['an empty title in one language', (squad) => { (squad.title as Record<string, string>).pt = '  ' }, /title\.pt is missing or empty/],
    ['a curiosity that is a plain string', (squad) => { squad.curiosity = 'One language only.' }, /curiosity must be \{ pt, en, es \}/],
    ['a titleType outside the TitleType union', (squad) => { squad.titleType = 'scudetto' }, /titleType "scudetto" is not a member of TitleType/],
    ['a short hex colour', (squad) => { squad.colors.primary = '#FFF' }, /colors\.primary must be #RRGGBB, got "#FFF"/],
    ['a colour name', (squad) => { squad.colors.secondary = 'red' }, /colors\.secondary must be #RRGGBB, got "red"/],
    ['a year that is not the id prefix', (squad) => { squad.year = 2000 }, /year 2000 does not match the id prefix 2001/],
    ['a position outside the Pos union', (squad) => { squad.players[3].pos = ['GK'] }, /player "Fixture Player 04": unknown position "GK"/],
    ['a player without position', (squad) => { squad.players[3].pos = [] }, /pos must be a non-empty array/],
    ['a role outside the Role union', (squad) => { squad.players[3].facts.role = 'starter' }, /facts\.role must be one of titular, rodizio, reserva/],
    ['a league that is not the league of the pool', (squad) => { squad.league = 'english' }, /league is "english", the pool manifest says "fixtureliga"/],
    ['no league at all', (squad) => { delete squad.league }, /league is null, the pool manifest says "fixtureliga"/],
  ])('reports %s', (_label, change, message) => {
    expectProblems(problemsAfter(editSquad(UNITED, change)), [[AT_UNITED, 'schema', message]])
  })

  it('reports a file whose name is not <id>.json', () => {
    const problems = problemsAfter((root) => renameSync(join(root, UNITED), join(root, `${LIGA}/united-2001.json`)))
    expectProblems(problems, [[AT_UNITED, 'schema', /the file is named united-2001\.json, it must be 2001-fixture-united\.json/]])
  })

  it('reports an id that is not <year>-<club-slug>, and a file that is not JSON', () => {
    expectProblems(problemsAfter(restage('2001-fixture-united', 'fixture-united')), [
      ['fixtureliga/fixture-united', 'schema', /must be <year>-<club-slug>/],
    ])
    expectProblems(problemsAfter(restage('2001-fixture-united', '2001-Fixture_United')), [
      ['fixtureliga/2001-Fixture_United', 'schema', /id must be lowercase ASCII letters, digits and hyphens/],
    ])
    expectProblems(problemsAfter((root) => writeFileSync(join(root, UNITED), '{ "id": ')), [
      [AT_UNITED, 'schema', /2001-fixture-united\.json is not valid JSON/],
    ])
  })
})

describe('rule 2: id unique across chunks', () => {
  it.each([
    ['a live JSON chunk', '1988-fixture-rovers', /already exists in the active chunk "libertadores"/],
    ['another live JSON chunk, even when that id is being replaced there', '1971-fixture-borough', /already exists in the active chunk "english"/],
    ['the champions chunk', '1990-fixture-continental', /already exists in the active chunk "champions"/],
  ])('reports an id that already exists in %s', (_label, id, message) => {
    expectProblems(problemsAfter(restage('2001-fixture-united', id)), [[`fixtureliga/${id}`, 'id-unique', message]])
  })

  it('reports an id staged in two chunks, on both sides', () => {
    expectProblems(problemsAfter(restage('2001-fixture-united', '1975-fixture-dynamo')), [
      ['english/1975-fixture-dynamo', 'id-unique', /also staged in the chunk "fixtureliga"/],
      ['fixtureliga/1975-fixture-dynamo', 'id-unique', /also staged in the chunk "english"/],
    ])
  })

  it('lets an english squad share its id with the champions module, as the live chunks do', () => {
    // buildChampionsPool keeps the English squad of a club-year and drops the champions one, so
    // 21 live ids (1977-liverpool, 2019-liverpool…) are in both. Only english gets that pass.
    const toContinental = (root: string) => {
      const from = '1975-fixture-dynamo'
      const to = '1990-fixture-continental'
      const squad = readJson<FixtureSquad>(root, `data-staging/english/${from}.json`)
      rmSync(join(root, `data-staging/english/${from}.json`))
      writeJson(root, `data-staging/english/${to}.json`, { ...squad, id: to, year: 1990 })
      edit<Rosters>(root, ENGLISH_ROSTERS, (rosters) => {
        rosters[to] = { ...rosters[from], id: to, year: 1990 }
        delete rosters[from]
      })
      edit<Provenance>(root, 'data-sources/english/provenance.json', (provenance) => {
        provenance.squads[to] = provenance.squads[from]
        delete provenance.squads[from]
      })
    }
    expectProblems(problemsAfter(toContinental), [])
    expectProblems(problemsAfter(restage('2001-fixture-united', '1990-fixture-continental')), [
      ['fixtureliga/1990-fixture-continental', 'id-unique', /already exists in the active chunk "champions"/],
    ])
  })
})

describe('rule 3: source', () => {
  it('reports a squad without a roster', () => {
    const problems = problemsAfter((root) => edit<Rosters>(root, LIGA_ROSTERS, (rosters) => { delete rosters['2001-fixture-united'] }))
    expectProblems(problems, [[AT_UNITED, 'source', /no roster in data-sources\/fixtureliga\/rosters\.json: a squad without a traceable source stays out/]])
  })

  it('reports a roster without provenance: it does not count as a source', () => {
    const problems = problemsAfter((root) => edit<Provenance>(root, LIGA_PROVENANCE, (provenance) => { delete provenance.squads['2001-fixture-united'] }))
    expectProblems(problems, [[AT_UNITED, 'source', /no entry in data-sources\/fixtureliga\/provenance\.json, so it does not count as a source/]])
  })

  it('reports a pool whose source files are missing', () => {
    expectProblems(problemsAfter((root) => rmSync(join(root, LIGA_ROSTERS))), [['fixtureliga/null', 'source', /rosters\.json is missing or unreadable/]])
    expectProblems(problemsAfter((root) => rmSync(join(root, LIGA_PROVENANCE))), [['fixtureliga/null', 'source', /provenance\.json is missing/]])
    expectProblems(problemsAfter((root) => edit<Manifest>(root, LIGA_POOL, (pool) => { pool.sources = 'data-sources/nowhere' })), [
      ['fixtureliga/null', 'source', /data-sources\/nowhere\/ does not exist/],
    ])
  })

  it.each<[string, (entry: Record<string, unknown>) => void, RegExp]>([
    ['no revid', (entry) => { delete entry.revid }, /wikipedia provenance needs an integer "revid"/],
    ['a revid that is not an integer', (entry) => { entry.revid = '1360639091' }, /wikipedia provenance needs an integer "revid"/],
    ['the article URL instead of the revision URL', (entry) => { entry.url = 'https://en.wikipedia.org/wiki/Fixture_United' }, /needs the permanent "url" of that revision/],
    ['the URL of another revision', (entry) => { entry.url = 'https://en.wikipedia.org/w/index.php?oldid=1' }, /needs the permanent "url" of that revision/],
    ['no source name', (entry) => { delete entry.source }, /has no "source"/],
  ])('reports wikipedia provenance with %s', (_label, change, message) => {
    const problems = problemsAfter((root) => edit<Provenance>(root, LIGA_PROVENANCE, (provenance) => change(provenance.squads['2001-fixture-united'])))
    expectProblems(problems, [[AT_UNITED, 'source', message]])
  })

  it.each<[string, (entry: Record<string, unknown>) => void, RegExp]>([
    ['no url', (entry) => { delete entry.url }, /"official-site" provenance needs a "url"/],
    ['a url that is not http', (entry) => { entry.url = 'the club yearbook' }, /"official-site" provenance needs a "url"/],
    ['no retrieved_at', (entry) => { delete entry.retrieved_at }, /"official-site" provenance needs "retrieved_at"/],
    ['a retrieved_at that is not a date', (entry) => { entry.retrieved_at = 'yesterday' }, /"official-site" provenance needs "retrieved_at"/],
    ['an archived_url that is not a URL', (entry) => { entry.archived_url = 'archive' }, /"archived_url" must be an http or https URL/],
  ])('reports non-wikipedia provenance with %s', (_label, change, message) => {
    const problems = problemsAfter((root) => edit<Provenance>(root, LIGA_PROVENANCE, (provenance) => change(provenance.squads['2002-fixture-athletic'])))
    expectProblems(problems, [[AT_ATHLETIC, 'source', message]])
  })

  it('accepts both provenance shapes of the contract', () => {
    expect(validateProvenance({ source: 'wikipedia', lang: 'en', title: 'T', revid: 1360639091, revtime: '2026-06-22T18:42:39Z', url: 'https://en.wikipedia.org/w/index.php?oldid=1360639091' })).toEqual([])
    expect(validateProvenance({ source: 'rsssf', url: 'https://example.org/a.html', retrieved_at: '2026-11-18' })).toEqual([])
    expect(validateProvenance({ source: 'transfermarkt', url: 'https://example.org/a', retrieved_at: '2026-11-18T18:00:00.000Z', archived_url: 'https://web.archive.org/web/2026/https://example.org/a' })).toEqual([])
    expect(validateProvenance(null)).toEqual(['the provenance entry must be an object'])
  })

  it('reports a player that is not in the source: the invented-player case', () => {
    const invented = { name: 'Fixture Invented 99', pos: ['CA'], overall: 70, facts: { role: 'reserva' } }
    expectProblems(problemsAfter(editSquad(UNITED, (squad) => { squad.players.push(invented) })), [
      [AT_UNITED, 'source', /player "Fixture Invented 99" is not in the source roster\. Players are never invented/],
    ])
    // The same squad is fine with 14 players, so a 12th or a 15th name cannot ride along unnoticed.
    expectProblems(problemsAfter(editSquad(UNITED, (squad) => { squad.players[12].name = 'Fixture Striker' })), [
      [AT_UNITED, 'source', /player "Fixture Striker" is not in the source roster/],
    ])
  })

  it('matches names without accents, case and punctuation', () => {
    const names = readJson<FixtureSquad>(FIXTURE_ROOT, ATHLETIC).players.map((player) => player.name)
    expect(names).toEqual(expect.arrayContaining(['Fixture Pláyer 03', 'FIXTURE PLAYER 05', 'Fixture-Player 06']))
    const source = readJson<Rosters>(FIXTURE_ROOT, LIGA_ROSTERS)['2002-fixture-athletic'].players.map((player) => player.name)
    for (const name of ['Fixture Pláyer 03', 'FIXTURE PLAYER 05', 'Fixture-Player 06']) expect(source).not.toContain(name)

    expect(normalizeName('Müller')).toBe(normalizeName('MULLER'))
    expect(normalizeName("O'Neill")).toBe(normalizeName('O Neill'))
    expect(normalizeName('Jean-Pierre Papin')).toBe(normalizeName('jean pierre papin'))
    expect(normalizeName('Søren Ødegaard')).toBe('sorenodegaard')
    expect(normalizeName('Łukasz Groß')).toBe('lukaszgross')
    expect(normalizeName('İlkay')).toBe('ilkay')
    expect(normalizeName('Fixture Player 03')).not.toBe(normalizeName('Fixture Player 04'))
  })

  it('accepts a display name through name-overrides.json, and only through it', () => {
    expect(readJson<Record<string, Record<string, string>>>(FIXTURE_ROOT, LIGA_OVERRIDES)).toEqual({ '2002-fixture-athletic': { Fixy: 'Fixture Player 04' } })
    expect(readJson<FixtureSquad>(FIXTURE_ROOT, ATHLETIC).players[3].name).toBe('Fixy')

    expectProblems(problemsAfter((root) => rmSync(join(root, LIGA_OVERRIDES))), [
      [AT_ATHLETIC, 'source', /player "Fixy" is not in the source roster/],
    ])
    // An override cannot launder a name: its target has to be in the roster…
    expectProblems(problemsAfter((root) => writeJson(root, LIGA_OVERRIDES, { '2002-fixture-athletic': { Fixy: 'Nobody Here' } })), [
      [AT_ATHLETIC, 'source', /player "Fixy": the name override points to "Nobody Here", who is not in the source roster/],
    ])
    // …and one source player backs one staged player.
    expectProblems(problemsAfter((root) => writeJson(root, LIGA_OVERRIDES, { '2002-fixture-athletic': { Fixy: 'Fixture Player 07' } })), [
      [AT_ATHLETIC, 'source', /player "Fixture Player 07" matches a source player that another staged player already uses/],
    ])
    expectProblems(problemsAfter((root) => writeJson(root, LIGA_OVERRIDES, { '2002-fixture-athletic': ['Fixy'] })), [
      ['fixtureliga/null', 'source', /name-overrides\.json must be/],
      [AT_ATHLETIC, 'source', /player "Fixy" is not in the source roster/],
    ])
  })

  it('lets a replacement keep a player of the live squad that the source does not have', () => {
    const staged = readJson<FixtureSquad>(FIXTURE_ROOT, ALBION).players.map((player) => player.name)
    const live = readJson<FixtureSquad>(FIXTURE_ROOT, LIVE_ALBION).players.map((player) => player.name)
    const source = readJson<Rosters>(FIXTURE_ROOT, ENGLISH_ROSTERS)['1970-fixture-albion'].players.map((player) => player.name)
    expect(staged).toContain('Fixture Player 14')
    expect(live).toContain('Fixture Player 14')
    expect(source).not.toContain('Fixture Player 14')
    expect(problemsAfter()).toEqual([])

    // The exemption is the live squad, nothing else: without it the same player has no source.
    expectProblems(problemsAfter((root) => rmSync(join(root, LIVE_ALBION))), [
      [AT_ALBION, 'source', /player "Fixture Player 14" is not in the source roster/],
    ])
    // It covers the players that are live, not a new name.
    expectProblems(problemsAfter(editSquad(ALBION, (squad) => { squad.players[13].name = 'Fixture Newcomer' })), [
      [AT_ALBION, 'source', /player "Fixture Newcomer" is not in the source roster/],
    ])
    // And a replacement still needs its own source.
    expectProblems(problemsAfter((root) => edit<Rosters>(root, ENGLISH_ROSTERS, (rosters) => { delete rosters['1970-fixture-albion'] })), [
      [AT_ALBION, 'source', /no roster in data-sources\/english\/rosters\.json/],
    ])
  })
})

describe('rule 4: coverage', () => {
  it('reports fewer than 11 players from the source', () => {
    expectProblems(problemsAfter(editSquad(UNITED, (squad) => { squad.players = squad.players.slice(0, 10) })), [
      [AT_UNITED, 'coverage', /^10 player\(s\) come from the source, at least 11 are needed$/],
    ])
    // 11 is enough.
    expect(problemsAfter(editSquad(UNITED, (squad) => { squad.players = squad.players.slice(0, 11) }))).toEqual([])
  })

  it('does not count the exempt players of a replacement as sourced', () => {
    const problems = problemsAfter((root) => edit<Rosters>(root, ENGLISH_ROSTERS, (rosters) => {
      const roster = rosters['1970-fixture-albion']
      roster.players = roster.players.filter((player) => !/0[5-8]$/.test(player.name))
    }))
    expectProblems(problems, [[AT_ALBION, 'coverage', /^10 player\(s\) come from the source/]])
  })

  it('reports 1 goalkeeper when the source has 2, and accepts 1 when the source has 1', () => {
    const oneKeeper = editSquad(UNITED, (squad) => { squad.players[1].pos = ['ZAG'] })
    expectProblems(problemsAfter(oneKeeper), [[AT_UNITED, 'coverage', /^1 goalkeeper, but the source roster has 2: stage at least 2$/]])
    const sourceWithOne = (root: string) => edit<Rosters>(root, LIGA_ROSTERS, (rosters) => { rosters['2001-fixture-united'].players[1].coarse = 'DF' })
    expect(problemsAfter(oneKeeper, sourceWithOne)).toEqual([])
  })

  it('reports a squad with no goalkeeper', () => {
    const problems = problemsAfter(editSquad(UNITED, (squad) => {
      squad.players[0].pos = ['ZAG']
      squad.players[1].pos = ['ZAG']
    }))
    expectProblems(problems, [[AT_UNITED, 'coverage', /^no goalkeeper/]])
  })
})

describe('rule 5: names unique inside the squad', () => {
  it.each([
    ['the same name twice', 'Fixture Player 05'],
    ['the same name with other accents, case and punctuation', 'FIXTURE pláyer-05'],
  ])('reports %s', (_label, name) => {
    const problems = problemsAfter(editSquad(UNITED, (squad) => { squad.players.push({ ...squad.players[4], name }) }))
    expectProblems(problems, [[AT_UNITED, 'name-unique', new RegExp(`player "${name}" repeats "Fixture Player 05"`)]])
  })

  it('compares the names of a squad in pairs', () => {
    expect(findDuplicateNames([{ name: 'José Sá' }, { name: 'Jose Sa' }, { name: 'José Sá Jr' }])).toEqual([{ name: 'Jose Sa', first: 'José Sá' }])
    expect(findDuplicateNames(readJson<FixtureSquad>(FIXTURE_ROOT, UNITED).players)).toEqual([])
  })
})

describe('rule 6: rating scale', () => {
  it.each<[string, number, unknown, RegExp]>([
    ['below 40', 1, 39, /player "Fixture Player 02": overall 39 must be an integer from 40 to 99/],
    ['above 99', 0, 100, /player "Fixture Player 01": overall 100 must be an integer from 40 to 99/],
    ['that is not an integer', 3, 77.5, /player "Fixture Player 04": overall 77\.5 must be an integer/],
    ['that is a string', 3, '77', /player "Fixture Player 04": overall "77" must be an integer/],
    ['that is missing', 3, undefined, /player "Fixture Player 04": overall null must be an integer/],
  ])('reports an overall %s', (_label, index, overall, message) => {
    expectProblems(problemsAfter(editSquad(UNITED, (squad) => { squad.players[index].overall = overall })), [[AT_UNITED, 'rating', message]])
  })

  const shift = (by: number) => editSquad(UNITED, (squad) => {
    for (const player of squad.players) player.overall = (player.overall as number) + by
  })
  const flat = (overall: number) => editSquad(UNITED, (squad) => {
    for (const player of squad.players) player.overall = overall
  })

  it('reports a squad whose top-11 mean is outside the range of the reference chunk', () => {
    expectProblems(problemsAfter(shift(10)), [
      [AT_UNITED, 'rating', /mean of the 11 highest overalls is 85\.73, outside 70\.00–80\.00 \(measured over the 3 squads of "english"\)/],
    ])
    expectProblems(problemsAfter(shift(-10)), [[AT_UNITED, 'rating', /is 65\.73, outside 70\.00–80\.00/]])
    // The range includes its ends.
    expect(problemsAfter(flat(80))).toEqual([])
    expect(problemsAfter(flat(70))).toEqual([])
    expectProblems(problemsAfter(flat(81)), [[AT_UNITED, 'rating', /is 81\.00, outside/]])
  })

  it('lets pool.json narrow the range, and widen it', () => {
    const range = (min: number, max: number) => (root: string) => edit<Manifest>(root, LIGA_POOL, (pool) => { pool.top11Mean = { min, max } })
    expectProblems(problemsAfter(range(70, 72)), [
      [AT_UNITED, 'rating', /is 75\.73, outside 70\.00–72\.00 \(top11Mean of pool\.json\)/],
      [AT_ATHLETIC, 'rating', /is 75\.73, outside 70\.00–72\.00 \(top11Mean of pool\.json\)/],
    ])
    expect(problemsAfter(range(60, 90), shift(10))).toEqual([])
    expectProblems(problemsAfter(range(90, 70)), [['fixtureliga/null', 'pool', /top11Mean must be \{ "min": n, "max": n \}/]])
  })
})

describe('pool.json and the layout of data-staging/', () => {
  const pool = (change: (manifest: Manifest) => void) => (root: string) => edit<Manifest>(root, LIGA_POOL, change)

  it.each<[string, (manifest: Manifest) => void, RegExp]>([
    ['a chunk that is not the directory', (manifest) => { manifest.chunk = 'seriea' }, /pool\.json says chunk "seriea", the directory is "fixtureliga"/],
    ['a rating reference that is not a live chunk', (manifest) => { manifest.ratingReference = 'premier' }, /ratingReference "premier" is not a live chunk \(champions, english, libertadores\)/],
    ['sources outside data-sources/', (manifest) => { manifest.sources = '../elsewhere' }, /pool\.json needs "sources": "data-sources\/<chunk>"/],
    ['an unknown key', (manifest) => { manifest.top11mean = { min: 60, max: 90 } }, /unknown key "top11mean"/],
  ])('reports a pool.json with %s', (_label, change, message) => {
    expectProblems(problemsAfter(pool(change)), [['fixtureliga/null', 'pool', message]])
  })

  it('reports a pool without pool.json, an empty pool and a stray file', () => {
    expectProblems(problemsAfter((root) => rmSync(join(root, LIGA_POOL))), [['fixtureliga/null', 'pool', /data-staging\/fixtureliga\/pool\.json is missing/]])
    expectProblems(problemsAfter((root) => {
      rmSync(join(root, UNITED))
      rmSync(join(root, ATHLETIC))
    }), [['fixtureliga/null', 'layout', /the pool "fixtureliga" has no squad file/]])
    expectProblems(problemsAfter((root) => writeFileSync(join(root, LIGA, 'notes.md'), 'x')), [
      ['fixtureliga/null', 'layout', /notes\.md: only pool\.json and <id>\.json files belong in a staged pool/],
    ])
    expectProblems(problemsAfter((root) => writeFileSync(join(root, 'data-staging/2001-fixture-united.json'), '{}')), [
      ['null/null', 'layout', /only README\.md and one directory per chunk belong here/],
    ])
    // What git and macOS leave behind is not data.
    expect(problemsAfter((root) => {
      writeFileSync(join(root, 'data-staging/README.md'), '# x\n')
      writeFileSync(join(root, 'data-staging/.gitkeep'), '')
      writeFileSync(join(root, LIGA, '.DS_Store'), '')
    })).toEqual([])
  })

  it('reports a league outside the League union when the chunk is live', () => {
    expectProblems(problemsAfter((root) => edit<Manifest>(root, ENGLISH_POOL, (manifest) => { manifest.league = 'premier' })), [
      ['english/null', 'pool', /league "premier" is not a League of src\/data\/types\.ts, and "english" is a live chunk/],
      [AT_ALBION, 'schema', /league is "english", the pool manifest says "premier"/],
      ['english/1975-fixture-dynamo', 'schema', /league is "english", the pool manifest says "premier"/],
    ])
  })

  it('refuses a staged champions chunk: it is a generated module, not a directory of JSON', () => {
    const problems = problemsAfter((root) => writeJson(root, 'data-staging/champions/pool.json', {
      chunk: 'champions', league: 'champions', sources: 'data-sources/english', ratingReference: 'champions',
    }))
    expectProblems(problems, [
      ['champions/null', 'layout', /"champions" is a generated TypeScript chunk/],
      ['champions/null', 'layout', /has no squad file/],
    ])
  })

  it('can measure the rating range over the champions module', () => {
    // The only champions squad of the fixture has a top-11 mean of 85: the staged 75.73 is outside.
    expectProblems(problemsAfter(pool((manifest) => { manifest.ratingReference = 'champions' })), [
      [AT_UNITED, 'rating', /outside 85\.00–85\.00 \(measured over the 1 squads of "champions"\)/],
      [AT_ATHLETIC, 'rating', /outside 85\.00–85\.00/],
    ])
  })
})

describe('draft identity references to a replaced squad', () => {
  // src/data/homonyms.json and src/data/playerAliases.json name players of live squads, and
  // tests/homonyms.test.ts fails when a named squad has no player of that name. A replacement can
  // take such a player out (Andrey of 2017-parana-b, in a group of "andrey"). Staged data cannot
  // fix an engine input, so the validator does not refuse the pool: it lists the reference for the
  // activation PR.
  const AT = { chunk: 'english', id: '1970-fixture-albion', rule: 'identity' }

  it('finds none while the replacement keeps every player the maps name', () => {
    // The fixture maps name the replaced squad three times: a homonym group, an alias of one of its
    // players and an alias that points to one.
    const { homonyms, aliases } = readIdentityMaps({ root: FIXTURE_ROOT }) as { homonyms: Homonyms; aliases: Aliases }
    expect(homonyms['fixture player 14']).toContainEqual(['1970-fixture-albion'])
    expect(Object.keys(aliases['1970-fixture-albion'])).toEqual(['fixture player 13'])
    expect(aliases['1972-fixture-county']['fixture player 02']).toEqual({ name: 'Fixture Player 03', squadId: '1970-fixture-albion' })

    const report = reportAfter()
    expect(report.problems).toEqual([])
    expect(report.identityRefs).toEqual([])
    expect(formatIdentityRefs(report.identityRefs)).toEqual([])
  })

  it('lists a homonym group that names a player who leaves the squad, without refusing the pool', () => {
    const report = reportAfter(albionWithout('Fixture Player 14'))
    expect(report.problems).toEqual([])
    expect(report.identityRefs).toEqual([{
      ...AT,
      message: 'src/data/homonyms.json has this squad in a group of "fixture player 14", and the staged squad has no player of that name: take the id out of the group',
    }])
    expect(formatSummary(report)).toBe(
      'data-staging: checked 2 pool(s), 4 squad(s) (english: 2, fixtureliga: 2), 1 replacement(s), against 5 live squad ids in 3 chunks: '
      + '0 problem(s), 1 draft identity reference(s) left to the activation PR',
    )
    const lines = formatIdentityRefs(report.identityRefs) as string[]
    expect(lines[0]).toMatch(/^Draft identity: 1 reference\(s\) of src\/data\/homonyms\.json or src\/data\/playerAliases\.json/)
    expect(lines.join('\n')).toContain('tests/homonyms.test.ts')
    expect(lines.at(-1)).toBe(`  [identity] english/1970-fixture-albion: ${report.identityRefs[0].message}`)
  })

  it('lists an alias of a player who leaves, and an alias that points to one', () => {
    const report = reportAfter(albionWithout('Fixture Player 13', 'Fixture Player 03', 'Fixture Player 14'))
    expect(report.problems).toEqual([])
    expect(report.identityRefs.map(({ chunk, id, rule }) => ({ chunk, id, rule }))).toEqual([AT, AT, AT])
    expect(report.identityRefs.map((reference) => reference.message)).toEqual([
      expect.stringMatching(/homonyms\.json has this squad in a group of "fixture player 14"/),
      expect.stringMatching(/playerAliases\.json has an alias for "fixture player 13" of this squad, and the staged squad has no player of that name: remove the alias/),
      expect.stringMatching(/playerAliases\.json points "fixture player 02" of 1972-fixture-county at "Fixture Player 03" of this squad, and the staged squad has no player of that name/),
    ])
  })

  it('reads a name as the draft does: accents and case do not count, spaces and punctuation do', () => {
    expect(identityKey('  Fixture PLÁYER 14 ')).toBe('fixture player 14')
    expect(identityKey("Andres D'Alessandro")).toBe("andres d'alessandro")
    const rename = (name: string) => editSquad(ALBION, (squad) => { squad.players[13].name = name })
    expect(reportAfter(rename('FIXTURE PLÁYER 14'))).toMatchObject({ problems: [], identityRefs: [] })
    // The same player for the source match (normalizeName), another key for the draft.
    expect(normalizeName('Fixture-Player 14')).toBe(normalizeName('Fixture Player 14'))
    const report = reportAfter(rename('Fixture-Player 14'))
    expect(report.problems).toEqual([])
    expect(report.identityRefs.map((reference) => reference.message)).toEqual([expect.stringMatching(/in a group of "fixture player 14"/)])
  })

  it('judges only the squads a staged pool replaces', () => {
    // A group that is already wrong about a squad nobody replaces is the business of tests/homonyms.test.ts.
    const report = reportAfter((root) => edit<Homonyms>(root, HOMONYMS, (homonyms) => {
      homonyms['fixture nobody'] = [['1988-fixture-rovers'], ['1975-fixture-dynamo'], ['2001-fixture-united']]
    }))
    expect(report).toMatchObject({ problems: [], identityRefs: [] })
    // The same wrong group about the replaced squad is listed.
    const replaced = reportAfter((root) => edit<Homonyms>(root, HOMONYMS, (homonyms) => { homonyms['fixture nobody'] = [['1970-fixture-albion']] }))
    expect(replaced.identityRefs.map((reference) => reference.message)).toEqual([expect.stringMatching(/in a group of "fixture nobody"/)])
  })

  it('counts the champions copy of an id: a name that copy still holds is held', () => {
    // An english id that is also in the champions module has two live copies, and the homonym test
    // accepts a name from either. Here the english copy is replaced by a squad without Player 14.
    const id = '1990-fixture-continental'
    const twoCopies = (root: string) => {
      const live = readJson<FixtureSquad>(root, LIVE_ALBION)
      writeJson(root, `src/data/squads/english/${id}.json`, { ...live, id, year: 1990 })
      const staged = readJson<FixtureSquad>(root, 'data-staging/english/1975-fixture-dynamo.json')
      rmSync(join(root, 'data-staging/english/1975-fixture-dynamo.json'))
      writeJson(root, `data-staging/english/${id}.json`, {
        ...staged, id, year: 1990, players: staged.players.filter((player) => player.name !== 'Fixture Player 14'),
      })
      edit<Rosters>(root, ENGLISH_ROSTERS, (rosters) => {
        rosters[id] = { ...rosters['1975-fixture-dynamo'], id, year: 1990 }
        delete rosters['1975-fixture-dynamo']
      })
      edit<Provenance>(root, 'data-sources/english/provenance.json', (provenance) => {
        provenance.squads[id] = provenance.squads['1975-fixture-dynamo']
        delete provenance.squads['1975-fixture-dynamo']
      })
    }
    const group = (name: string) => (root: string) => edit<Homonyms>(root, HOMONYMS, (homonyms) => { homonyms[name] = [[id]] })
    const champions = (parseChampionsSquads(readFileSync(join(FIXTURE_ROOT, 'src/data/squadsData.champions.ts'), 'utf8')) as FixtureSquad[])
      .find((squad) => squad.id === id)!
    expect(champions.players.map((player) => player.name)).toContain('Fixture Player 14')

    expect(reportAfter(twoCopies, group('fixture player 14'))).toMatchObject({ problems: [], identityRefs: [] })
    const neither = reportAfter(twoCopies, group('fixture player 99'))
    expect(neither.problems).toEqual([])
    expect(neither.identityRefs).toEqual([
      { chunk: 'english', id, rule: 'identity', message: expect.stringMatching(/in a group of "fixture player 99"/) },
    ])
    // The pure function, on the same case.
    const staged = champions.players.filter((player) => player.name !== 'Fixture Player 14')
    const homonyms = { 'fixture player 14': [[id]] }
    expect(findStaleIdentityRefs({ id, players: staged, homonyms })).toHaveLength(1)
    expect(findStaleIdentityRefs({ id, players: staged, otherCopies: [champions.players], homonyms })).toEqual([])
  })

  it('agrees with the game: no live squad, staged again as it is, leaves a reference behind', () => {
    // The same reading of the two maps as tests/homonyms.test.ts ("names only squads that exist, each
    // with a player of that name"): if this one fails and that one passes, identityKey drifted from the draft.
    const maps = readIdentityMaps({ root: REPO_ROOT }) as { homonyms: Homonyms; aliases: Aliases }
    expect(Object.keys(maps.homonyms).length).toBeGreaterThan(150)
    expect(Object.keys(maps.aliases).length).toBeGreaterThan(30)
    for (const key of [...Object.keys(maps.homonyms), ...Object.values(maps.aliases).flatMap((names) => Object.keys(names))]) {
      expect(identityKey(key), key).toBe(key)
    }

    const active = readActiveSquads({ root: REPO_ROOT }) as {
      chunks: Map<string, Map<string, { squad: FixtureSquad }>>
      championsSquads: () => FixtureSquad[]
    }
    const championsCopies = new Map<string, FixtureSquad['players'][]>()
    for (const squad of active.championsSquads()) championsCopies.set(squad.id, [...(championsCopies.get(squad.id) ?? []), squad.players])
    const cited = new Set([
      ...Object.values(maps.homonyms).flat(2),
      ...Object.keys(maps.aliases),
      ...Object.values(maps.aliases).flatMap((names) => Object.values(names).map((target) => target.squadId)),
    ])
    const stale: string[] = []
    let checked = 0
    for (const squads of active.chunks.values()) {
      for (const [id, { squad }] of squads) {
        if (cited.has(id)) checked += 1
        const refs = findStaleIdentityRefs({ id, players: squad.players, otherCopies: championsCopies.get(id) ?? [], ...maps }) as string[]
        stale.push(...refs.map((message) => `${id}: ${message}`))
      }
    }
    expect(checked).toBeGreaterThan(400)
    expect(stale).toEqual([])
  })
})

describe('isolation: nothing staged can ship', () => {
  // Same options as scripts/build-engine-bundle.mjs and tests/engineBundleDrift.test.ts.
  async function engineModuleIds(): Promise<string[]> {
    const outDir = tempDir()
    const result = await build({
      root: REPO_ROOT,
      configFile: false,
      publicDir: false,
      logLevel: 'error',
      build: {
        ssr: resolve(REPO_ROOT, 'supabase/functions/_shared/engineBundle.entry.ts'),
        outDir,
        emptyOutDir: false,
        minify: false,
        sourcemap: false,
        target: 'es2022',
        rollupOptions: { output: { entryFileNames: 'engineBundle.mjs', format: 'es', codeSplitting: false } },
      },
    })
    const outputs = Array.isArray(result) ? result[0].output : (result as { output: { type: string; moduleIds?: string[] }[] }).output
    const chunk = outputs.find((entry) => entry.type === 'chunk') as { moduleIds?: string[] } | undefined
    if (!chunk) throw new Error('engine bundle build produced no chunk')
    return chunk.moduleIds ?? []
  }

  it('keeps data-staging/ out of the inputs of ENGINE_FINGERPRINT', async () => {
    const moduleIds = await engineModuleIds()
    const inputs = engineFingerprintInputs({ root: REPO_ROOT, moduleIds }) as string[]

    // Guard the guard: this is the real input list, squads and module graph.
    expect(inputs.length).toBeGreaterThan(900)
    expect(inputs).toContain('src/data/squads/english/1955-newcastle.json')
    expect(inputs).toContain('src/engine/sim.ts')

    expect(inputs.filter((path) => path.includes('data-staging'))).toEqual([])
    expect(moduleIds.filter((id) => id.includes('data-staging'))).toEqual([])
    // The squad walk starts at src/data/squads; every data input comes from there.
    expect(inputs.filter((path) => path.endsWith('.json') && !path.startsWith('src/data/'))).toEqual([])
  })

  it('does not move the fingerprint when a staged file is added, and moves it when the pool is activated', () => {
    const root = fixtureCopy()
    // The pool rule files the fingerprint reads besides the module graph (scripts/engineFingerprint.mjs).
    writeFileSync(join(root, 'src/data/clubWorldCupPool.ts'), 'export {}\n')
    writeFileSync(join(root, 'src/data/squadEditions.ts'), 'export {}\n')
    const fingerprint = () => computeEngineFingerprint({ root, moduleIds: [] }) as { fingerprint: string; inputs: string[] }

    const before = fingerprint()
    expect(before.inputs).toContain('src/data/squads/english/1970-fixture-albion.json')

    restage('2001-fixture-united', '2003-fixture-united')(root)
    edit<FixtureSquad>(root, ATHLETIC, (squad) => { squad.players[0].overall = 79 })
    writeJson(root, 'data-staging/seriea/2025-anything.json', { id: '2025-anything' })
    expect(fingerprint()).toEqual(before)

    // The control: the very same bytes under src/data/squads are an input.
    rmSync(join(root, 'data-staging/seriea'), { recursive: true })
    const activation = activateStagedSquads({ root, chunk: 'fixtureliga' }) as { ok: boolean }
    expect(activation.ok).toBe(true)
    const after = fingerprint()
    expect(after.fingerprint).not.toBe(before.fingerprint)
    expect(after.inputs.filter((path) => !before.inputs.includes(path))).toEqual([
      'src/data/squads/fixtureliga/2002-fixture-athletic.json',
      'src/data/squads/fixtureliga/2003-fixture-united.json',
    ])
  })

  // Everything that builds, or is copied into, something a player or a server receives: the web
  // bundle (src, public, index.html, the Vite plugins), the engine bundle and the replay pools
  // (scripts/build-engine-bundle.mjs reads src/data/squads.ts), the Edge and Pages functions, the
  // public squad pages (scripts/site-content*) and the OTA zip (scripts/ota*, built from dist/).
  const SHIPPING_SCRIPT = /^(?:site-content|ota|build-engine-bundle|engineFingerprint|native-prune|nativeBundleAsserts|smoke-dist|static-posthog|assert-production-env|publish-daily-agenda)/
  function shippingFiles(root: string): string[] {
    const roots = [
      'src', 'supabase/functions', 'functions', 'public', 'index.html', 'capacitor.config.ts',
      ...readdirSync(root).filter((name) => /^vite.*\.ts$/.test(name)),
      ...readdirSync(join(root, 'scripts')).filter((name) => SHIPPING_SCRIPT.test(name)).map((name) => `scripts/${name}`),
    ]
    return roots.flatMap((entry) => {
      const path = join(root, entry)
      if (!existsSync(path)) return []
      return statSync(path).isDirectory() ? listFiles(path) : [path]
    })
  }
  const naming = (files: string[], root: string) => files
    .filter((file) => readFileSync(file).includes('data-staging'))
    .map((file) => file.slice(root.length + 1))

  it('is named by no file that builds the web bundle, the engine bundle, the replay pools, the OTA zip or the site pages', () => {
    const files = shippingFiles(REPO_ROOT)
    const swept = files.map((file) => file.slice(REPO_ROOT.length + 1))
    // Guard the guard: the sweep really read the files that decide what ships.
    expect(swept.length).toBeGreaterThan(1500)
    expect(swept).toEqual(expect.arrayContaining([
      'src/data/squads.ts',
      'src/data/squadsData.english.ts',
      'src/data/squads/english/1955-newcastle.json',
      'supabase/functions/_shared/engineBundle.entry.ts',
      'supabase/functions/_shared/engineBundle.mjs',
      'index.html',
      'vite.config.ts',
      'vite.squad-language-pools.ts',
      'vite.site-content.ts',
      'vite.daily-duel-names.ts',
      'scripts/build-engine-bundle.mjs',
      'scripts/engineFingerprint.mjs',
      'scripts/site-content.mjs',
      'scripts/site-content/squads.mjs',
      'scripts/ota.mjs',
      'scripts/otaFingerprint.mjs',
    ]))
    expect(swept.some((file) => file.startsWith('functions/'))).toBe(true)
    expect(swept.some((file) => file.startsWith('public/'))).toBe(true)

    expect(naming(files, REPO_ROOT)).toEqual([])
  })

  it('would catch such a file: the sweep finds a planted reference', () => {
    const root = tempDir()
    mkdirSync(join(root, 'src/data'), { recursive: true })
    mkdirSync(join(root, 'scripts/site-content'), { recursive: true })
    writeFileSync(join(root, 'src/data/squads.ts'), "const staged = import.meta.glob('../../data-staging/**/*.json')\n")
    writeFileSync(join(root, 'src/clean.ts'), 'export {}\n')
    writeFileSync(join(root, 'vite.staged.ts'), "const dir = 'data-staging'\n")
    writeFileSync(join(root, 'scripts/site-content/squads.mjs'), '// reads data-staging too\n')
    writeFileSync(join(root, 'scripts/ota.mjs'), "copy('data-staging')\n")
    writeFileSync(join(root, 'scripts/stagedSquads.mjs'), "export const STAGING_DIR = 'data-staging'\n")
    expect(naming(shippingFiles(root), root).sort()).toEqual([
      'scripts/ota.mjs', 'scripts/site-content/squads.mjs', 'src/data/squads.ts', 'vite.staged.ts',
    ])
  })

  it('is outside every tsconfig, and the staging scripts use the Node standard library only', () => {
    const configs = readdirSync(REPO_ROOT).filter((name) => /^tsconfig.*\.json$/.test(name))
    expect(configs.length).toBeGreaterThanOrEqual(4)
    for (const name of configs) {
      const text = readFileSync(join(REPO_ROOT, name), 'utf8')
      expect(text, name).not.toContain('data-staging')
      // A tsconfig with neither "include" nor "files" takes the whole repository.
      const lists = [...text.matchAll(/"(?:include|files)"\s*:\s*\[([^\]]*)\]/g)]
      expect(lists.length, name).toBeGreaterThan(0)
      const globs = lists.flatMap((list) => [...list[1].matchAll(/"([^"]+)"/g)].map((match) => match[1]))
      expect(globs.filter((glob) => /^(?:\.\/?|\*|data-)/.test(glob)), name).toEqual([])
    }

    const imports = (file: string) => [...readFileSync(join(REPO_ROOT, file), 'utf8').matchAll(/^import [^'\n]*'([^'\n]+)'$|^\} from '([^'\n]+)'$/gm)]
      .map((match) => match[1] ?? match[2]).sort()
    expect(imports('scripts/stagedSquads.mjs')).toEqual(['node:fs', 'node:path', 'node:url'])
    expect(imports('scripts/activate-staged-squads.mjs')).toEqual(['./stagedSquads.mjs', 'node:fs', 'node:path', 'node:url'])
    // No git, no network, no other process.
    for (const file of ['scripts/stagedSquads.mjs', 'scripts/activate-staged-squads.mjs']) {
      const source = readFileSync(join(REPO_ROOT, file), 'utf8')
      expect(source, file).not.toMatch(/child_process|node:https?|node:net|\bfetch\(|\bimport\(|\brequire\(/)
    }
  })
})

describe('scripts/activate-staged-squads.mjs', () => {
  interface Move { id: string; from: string; to: string; replaces: boolean }
  interface Activation {
    ok: boolean; dryRun: boolean; problems: Problem[]; identityRefs: Problem[]; moves: Move[]; moved: Move[]; removed: string[]; newChunk: boolean
  }
  const activate = (options: { root: string; chunk: string; dryRun?: boolean }) => activateStagedSquads(options) as Activation

  it('plans a dry run and moves nothing', () => {
    const root = fixtureCopy()
    const before = snapshot(root)
    const result = activate({ root, chunk: 'fixtureliga', dryRun: true })

    expect(result).toMatchObject({ ok: true, dryRun: true, newChunk: true, problems: [], moved: [], removed: [] })
    expect(result.moves).toEqual([
      { id: '2001-fixture-united', from: UNITED, to: 'src/data/squads/fixtureliga/2001-fixture-united.json', replaces: false },
      { id: '2002-fixture-athletic', from: ATHLETIC, to: 'src/data/squads/fixtureliga/2002-fixture-athletic.json', replaces: false },
    ])
    expect(planActivation({ root, chunk: 'fixtureliga' })).toMatchObject({ moves: result.moves, problems: [] })
    expect(snapshot(root)).toEqual(before)
  })

  it('refuses to move anything while the validator reports a problem for the chunk', () => {
    const root = fixtureCopy()
    editSquad(UNITED, (squad) => { squad.players[12].name = 'Fixture Invented 99' })(root)
    const before = snapshot(root)

    const result = activate({ root, chunk: 'fixtureliga' })
    expect(result).toMatchObject({ ok: false, moves: [], moved: [], removed: [] })
    expectProblems(result.problems, [[AT_UNITED, 'source', /"Fixture Invented 99" is not in the source roster/]])
    expect(snapshot(root)).toEqual(before)

    // A problem of another chunk does not hold this one back; a problem of the whole directory does.
    expect(activate({ root, chunk: 'english', dryRun: true }).ok).toBe(true)
    writeFileSync(join(root, 'data-staging/stray.json'), '{}')
    expectProblems(activate({ root, chunk: 'english' }).problems, [['null/null', 'layout', /stray\.json/]])
    expect(existsSync(join(root, 'data-staging/english'))).toBe(true)
  })

  it('refuses a chunk that is not staged, and a chunk name that is a path', () => {
    const root = fixtureCopy()
    const before = snapshot(root)
    expectProblems(activate({ root, chunk: 'seriea' }).problems, [['seriea/null', 'activation', /data-staging\/seriea\/ does not exist/]])
    expectProblems(activate({ root, chunk: '../english' }).problems, [['../english/null', 'activation', /is not a chunk name/]])
    expect(snapshot(root)).toEqual(before)
  })

  it('moves a pool of a new chunk into src/data/squads/<chunk>/ and removes the staged directory', () => {
    const root = fixtureCopy()
    const before = snapshot(root)
    const result = activate({ root, chunk: 'fixtureliga' })

    expect(result).toMatchObject({ ok: true, dryRun: false, newChunk: true, removed: [LIGA] })
    expect(result.moved).toEqual(result.moves)
    const after = snapshot(root)
    // Byte for byte the staged files, pool.json gone with the directory, everything else untouched.
    const expected = { ...before }
    for (const name of ['2001-fixture-united', '2002-fixture-athletic']) {
      expected[`src/data/squads/fixtureliga/${name}.json`] = before[`${LIGA}/${name}.json`]
      delete expected[`${LIGA}/${name}.json`]
    }
    delete expected[LIGA_POOL]
    expect(after).toEqual(expected)
    expect(existsSync(join(root, LIGA))).toBe(false)
    expect(existsSync(join(root, 'data-staging/english'))).toBe(true)

    // What is left staged is still valid against the new live chunk, and a second run has nothing to move.
    expect(validateStagedSquads({ root })).toEqual([])
    expect(activate({ root, chunk: 'fixtureliga' }).ok).toBe(false)
  })

  it('replaces the live squad of the same id in a live chunk, and adds the new one', () => {
    const root = fixtureCopy()
    const before = snapshot(root)
    const result = activate({ root, chunk: 'english' })

    expect(result).toMatchObject({ ok: true, newChunk: false })
    expect(result.moves.map((move) => [move.id, move.replaces])).toEqual([['1970-fixture-albion', true], ['1975-fixture-dynamo', false]])
    const after = snapshot(root)
    expect(after[LIVE_ALBION]).toBe(before[ALBION])
    expect(after[LIVE_ALBION]).not.toBe(before[LIVE_ALBION])
    expect(after['src/data/squads/english/1975-fixture-dynamo.json']).toBe(before['data-staging/english/1975-fixture-dynamo.json'])
    for (const untouched of ['src/data/squads/english/1971-fixture-borough.json', 'src/data/squads/english/1972-fixture-county.json']) {
      expect(after[untouched]).toBe(before[untouched])
    }
    expect(readdirSync(join(root, 'src/data/squads/english')).sort()).toEqual([
      '1970-fixture-albion.json', '1971-fixture-borough.json', '1972-fixture-county.json', '1975-fixture-dynamo.json',
    ])
    expect(existsSync(join(root, 'data-staging/english'))).toBe(false)
    expect(validateStagedSquads({ root })).toEqual([])
  })

  it('writes a replacement over the file that holds the id, so the id never lives in two files', () => {
    const root = fixtureCopy()
    renameSync(join(root, LIVE_ALBION), join(root, 'src/data/squads/english/albion-1970.json'))
    const staged = readFileSync(join(root, ALBION), 'utf8')

    const result = activate({ root, chunk: 'english' })
    expect(result.ok).toBe(true)
    expect(result.moves[0]).toEqual({ id: '1970-fixture-albion', from: ALBION, to: 'src/data/squads/english/albion-1970.json', replaces: true })
    expect(readFileSync(join(root, 'src/data/squads/english/albion-1970.json'), 'utf8')).toBe(staged)
    expect(existsSync(join(root, LIVE_ALBION))).toBe(false)
  })

  it('refuses to overwrite a live file that holds another squad', () => {
    const root = fixtureCopy()
    // The live chunk keeps another squad in the file name the staged one would take.
    renameSync(join(root, 'src/data/squads/english/1971-fixture-borough.json'), join(root, 'src/data/squads/english/1975-fixture-dynamo.json'))
    const before = snapshot(root)

    const result = activate({ root, chunk: 'english' })
    expect(result).toMatchObject({ ok: false, moves: [], moved: [] })
    expectProblems(result.problems, [
      ['english/1975-fixture-dynamo', 'activation', /1975-fixture-dynamo\.json already exists and holds the squad "1971-fixture-borough"/],
    ])
    expect(snapshot(root)).toEqual(before)
  })

  it('prints the plan and the follow-up steps from the command line', () => {
    const run = (...args: string[]) => spawnSync(process.execPath, [ACTIVATE_SCRIPT, ...args], { encoding: 'utf8', timeout: spawnTimeoutMs() })
    const root = fixtureCopy()
    const before = snapshot(root)

    const dry = run('fixtureliga', '--dry-run', `--root=${root}`)
    expect(dry.status, dry.stderr).toBe(0)
    expect(dry.stdout).toContain('Dry run: would move 2 squad(s) of "fixtureliga" into src/data/squads/fixtureliga/ (2 new, 0 replacing a live squad; new chunk).')
    expect(dry.stdout).toContain(`${UNITED} -> src/data/squads/fixtureliga/2001-fixture-united.json`)
    for (const step of ['src/data/squads.ts', '`League` union', 'npm run build:engine-bundle', 'npm run replay-pools:upload', 'AGENTS.md', '--rollout=100']) {
      expect(dry.stdout).toContain(step)
    }
    expect(snapshot(root)).toEqual(before)

    expect(run(`--root=${root}`).status).toBe(2)
    expect(run('fixtureliga', '--force', `--root=${root}`).status).toBe(2)

    const missing = run('seriea', `--root=${root}`)
    expect(missing.status).toBe(1)
    expect(missing.stderr).toContain('Nothing was moved')
    expect(snapshot(root)).toEqual(before)

    const real = run('english', `--root=${root}`)
    expect(real.status, real.stderr).toBe(0)
    expect(real.stdout).toContain('Moved 2 squad(s) of "english" into src/data/squads/english/ (1 new, 1 replacing a live squad).')
    expect(real.stdout).toContain('Removed data-staging/english/.')
    expect(real.stdout).toContain('"english" is already wired')
    expect(existsSync(join(root, 'data-staging/english'))).toBe(false)
  })

  it('hands the draft identity references of a replaced squad to the activation PR, and still moves the pool', () => {
    const run = (...args: string[]) => spawnSync(process.execPath, [ACTIVATE_SCRIPT, ...args], { encoding: 'utf8', timeout: spawnTimeoutMs() })
    const root = fixtureCopy()
    albionWithout('Fixture Player 14')(root)
    const before = snapshot(root)
    const reference = '[identity] english/1970-fixture-albion: src/data/homonyms.json has this squad in a group of "fixture player 14"'

    const plan = activate({ root, chunk: 'english', dryRun: true })
    expect(plan).toMatchObject({ ok: true, problems: [] })
    expect(plan.identityRefs).toEqual([{ chunk: 'english', id: '1970-fixture-albion', rule: 'identity', message: expect.stringMatching(/"fixture player 14"/) }])
    // They belong to the chunk that replaces the squad.
    expect(activate({ root, chunk: 'fixtureliga', dryRun: true })).toMatchObject({ ok: true, identityRefs: [] })

    const dry = run('english', '--dry-run', `--root=${root}`)
    expect(dry.status, dry.stderr).toBe(0)
    expect(dry.stdout).toContain('After the real run, the activation PR still needs:')
    expect(dry.stdout).toContain('- Draft identity: 1 reference(s) of src/data/homonyms.json or src/data/playerAliases.json')
    expect(dry.stdout).toContain(reference)
    expect(snapshot(root)).toEqual(before)
    expect(run('fixtureliga', '--dry-run', `--root=${root}`).stdout).not.toContain('Draft identity')

    const real = run('english', `--root=${root}`)
    expect(real.status, real.stderr).toBe(0)
    expect(real.stdout).toContain('Moved 2 squad(s) of "english"')
    expect(real.stdout).toContain('The activation PR still needs:')
    expect(real.stdout).toContain(reference)
    // The maps are not the script's to edit: the reference is still there for the PR to fix.
    expect(snapshot(root)[HOMONYMS]).toBe(before[HOMONYMS])
    expect(readJson<FixtureSquad>(root, LIVE_ALBION).players.map((player) => player.name)).not.toContain('Fixture Player 14')
  })

  it('puts the identity references before the engine bundle step, and says nothing when there is none', () => {
    const identityRefs = [{ chunk: 'cup', id: '2017-fixture-b', rule: 'identity', message: 'src/data/homonyms.json has this squad in a group of "x"' }]
    const steps = followUpSteps({ chunk: 'cup', newChunk: false, identityRefs }) as string[]
    const identity = steps.findIndex((line) => line.startsWith('Draft identity: 1 reference(s)'))
    const bundle = steps.findIndex((line) => line.includes('npm run build:engine-bundle'))
    expect(identity).toBeGreaterThan(-1)
    expect(bundle).toBeGreaterThan(identity)
    expect(steps).toContain('  [identity] cup/2017-fixture-b: src/data/homonyms.json has this squad in a group of "x"')
    expect((followUpSteps({ chunk: 'cup', newChunk: false }) as string[]).join('\n')).not.toContain('Draft identity')
    for (const file of [HOMONYMS, ALIASES, 'tests/homonyms.test.ts']) {
      expect(steps.join('\n'), file).toContain(file)
      expect(existsSync(join(REPO_ROOT, file)), file).toBe(true)
    }
  })

  // Skipped in the public repository: it reads the agent instruction file, which the owner adds after the bootstrap.
  it.skip('names every step the activation PR still needs', () => {
    const text = (followUpSteps({ chunk: 'seriea', newChunk: true }) as string[]).join('\n')
    for (const step of [
      'src/data/squadsData.seriea.ts', 'src/data/squads.ts', '`League` union', 'vite.squad-language-pools.ts', 'tests/engine.test.ts',
      'npm run build:engine-bundle', 'src/engine/engineFingerprint.generated.ts', 'supabase/functions/_shared/engineBundle.mjs',
      'npm run replay-pools:upload', 'npm run check', 'migrations -> edge functions -> front end', '--rollout=100',
    ]) expect(text).toContain(step)
    // Every file it sends the developer to exists.
    for (const file of ['src/data/squads.ts', 'src/data/types.ts', 'src/data/squadsData.english.ts', 'src/data/poolStats.ts', 'vite.squad-language-pools.ts',
      'tests/engine.test.ts', 'tests/harness.ts', 'tests/engineBundleDrift.test.ts', 'scripts/build-engine-bundle.mjs', 'src/engine/dailyReplay.ts',
      'scripts/site-content/squads.mjs', 'AGENTS.md']) {
      expect(text, file).toContain(file)
      expect(existsSync(join(REPO_ROOT, file)), file).toBe(true)
    }
  })
})
