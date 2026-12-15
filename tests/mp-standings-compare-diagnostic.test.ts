// The diagnostic export of the nightly standings compare (scripts/mp-refactor/standings-compare.ts,
// --diagnostic-dir): first the loss it answers, reproduced on a synthetic database, and what the
// lines of a run without the flag never name; then what the flag keeps, what it never prints,
// that it changes nothing the gate reads, where the ids file goes, and its retention.
//
// The database is tests/mpStandingsCompareFixture.ts (made-up ids and names). The last block runs
// the real entry point under Deno, with tests/deno/standingsCompareFakePostgres.ts in place of
// postgres.js: no connection is ever opened.
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
  chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync,
  utimesSync, writeFileSync,
} from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterAll, describe, expect, it, vi } from 'vitest'

// postgres.ts imports postgres.js from deno.land, which only Deno loads; nothing here connects.
vi.mock('../supabase/functions/_shared/mpSettlement/postgres.ts', () => ({
  MP_SETTLEMENT_DB_URL: 'MP_SETTLEMENT_DB_URL',
  connectSettlementSql: () => {
    throw new Error('no database in this test')
  },
}))

import { MP_SCORING_FORMULA_VERSION } from '../supabase/functions/_shared/mpSettlement/compute'
import type { StandingsDiff } from '../supabase/functions/_shared/mpSettlement/compare'
import { recordMismatch, recordRelease, runCompare, withExplainedUsers } from '../scripts/mp-refactor/standings-compare'
import {
  AGGREGATE_MISMATCH_HINT, aggregateIdsFileWarning, aggregateMismatchReport, COMPARE_SAMPLE_SIZE, defaultMismatchIdsFile, mismatchReport,
  parseCompareArgs,
} from '../scripts/mp-refactor/standings-compare-args'
import {
  aliasOf, buildDiagnosticExport, cleanDiagnosticDir, comparatorSources, DIAGNOSTIC_ALIAS_KEY_FILE, DIAGNOSTIC_KEEP_BYTES, DIAGNOSTIC_KEEP_DAYS,
  DIAGNOSTIC_KEEP_FILES, DIAGNOSTIC_LIMITS, DIAGNOSTIC_SCHEMA_VERSION, DIAGNOSTIC_TEMP_MAX_AGE_MS, diagnosticFileName,
  openCompareDiagnostic, plainCompareLines, prepareDiagnosticDir, windowLabel, writeDiagnosticFile, writeMismatchIdsFile,
  type DiagnosticDir, type DiagnosticExport, type DiagnosticOutcome,
} from '../scripts/mp-refactor/standings-compare-diagnostic'
import {
  cleanScenario, fakeSql, FIXTURE_COMPETITIONS, FIXTURE_EVENT_ID, FIXTURE_MISMATCH_ID, FIXTURE_NAME_MARKERS, FIXTURE_RELEASE_ID,
  fixtureUserId, mismatchScenario, type ExpectedDelta, type FakeScenario, type FakeWrite,
} from './mpStandingsCompareFixture'

/** The operator's cron keeps this many characters of each line (it is not in this repository). */
const CRON_LINE_MAX = 300
const cronLine = (line: string) => line.slice(0, CRON_LINE_MAX)

const NOW = '2026-11-30T12:00:00.000Z'
const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i
/** A complete difference inside a line of a run without the flag, cut or not. */
const LEGACY_DIFF = /\{"check":"[^"]*","userId":"[^"]*","field":"[^"]*","sql":(?:"[^"]*"|null),"standings":(?:"[^"]*"|null)(?:,"redacted":true)?\}/g
/** What such a line holds. */
interface PlainLine {
  window: string
  differing_users: number
  explained_users: number
  diffs: Array<{ check: string; userId: string; field: string; sql: string | null; standings: string | null; redacted?: true }>
}
const IDS_FILE = defaultMismatchIdsFile(FIXTURE_MISMATCH_ID)
const META = { formulaVersion: MP_SCORING_FORMULA_VERSION, legacySchema: 'public', sources: {} }
const DIRTY: DiagnosticOutcome = { complete: true, exitCode: 1, mismatch: FIXTURE_MISMATCH_ID, release: null }
/** Windows of the fixture: 2 seasons, 2 arenas, 1 weekend, goals, assists, 8 competitions. */
const WINDOWS = 15
const DIFFERING_WINDOWS = 11
/** 31 per season window, 3 in the weekend, 30 in the competitions. */
const DELTAS = 95

const root = realpathSync(mkdtempSync(join(tmpdir(), 'mp-compare-diagnostic-')))
/** A directory inside this checkout that the tests ask for and that must never come to exist. */
const IN_REPO = resolve('output', 'standings-diagnostic-test')
const outputExisted = existsSync(resolve('output'))
afterAll(() => {
  // Should a refusal ever fail, the checkout is left as it was.
  rmSync(IN_REPO, { recursive: true, force: true })
  if (!outputExisted && existsSync(resolve('output')) && readdirSync(resolve('output')).length === 0) rmSync(resolve('output'), { recursive: true })
  if (existsSync('diagnostics') && readdirSync('diagnostics').join() === 'out') rmSync('diagnostics', { recursive: true })
  // A test that failed between its two chmod calls must not leave a directory rmSync cannot enter.
  for (const name of readdirSync(root)) try { chmodSync(join(root, name), 0o700) } catch { /* not a directory of ours */ }
  rmSync(root, { recursive: true, force: true })
})

let dirs = 0
/** A directory name of its own under the test root, not created yet. */
function freshDir(): string {
  return join(root, `diagnostic-${++dirs}`)
}

function mode(path: string): number {
  return lstatSync(path).mode & 0o777
}

function exportsIn(dir: string): string[] {
  return readdirSync(dir).filter((name) => name.startsWith('standings-compare-diagnostic-') && name.endsWith('.json')).sort()
}

function readExport(dir: string, name: string): DiagnosticExport {
  return JSON.parse(readFileSync(join(dir, name), 'utf8')) as DiagnosticExport
}

function aliasKeyOf(dir: string): Uint8Array {
  return new Uint8Array(Buffer.from(readFileSync(join(dir, DIAGNOSTIC_ALIAS_KEY_FILE), 'utf8').trim(), 'hex'))
}

/** No user id, no event id, no name, no secret and no path of this machine. */
function expectNoLeak(text: string, where: string) {
  expect(text, where).not.toMatch(UUID)
  for (const marker of [...FIXTURE_NAME_MARKERS, root, tmpdir(), homedir(), process.cwd(), 'SEGREDO-FIXTURE', 'postgres://']) {
    expect(text, `${where}: ${marker}`).not.toContain(marker)
  }
}

/** The deltas an export must hold for the fixture's differences: every one, under the directory's key. */
function exportedDeltas(expected: readonly ExpectedDelta[], document: DiagnosticExport, key: Uint8Array, explained = false) {
  const deltas = []
  for (const window of document.windows) {
    const kind = window.window.startsWith('season:') ? 'season' : window.window.startsWith('weekend:') ? 'weekend' : window.window
    for (const delta of expected.filter((candidate) => candidate.window === kind)) {
      deltas.push({
        window: window.window, position: window.position, field: delta.field, user: aliasOf(key, 'u', delta.userId),
        sql: delta.sql, standings: delta.standings, explained, ...(delta.field === 'display_name' ? { redacted: true } : {}),
      })
    }
  }
  return deltas
}

const sorted = <T>(rows: readonly T[]) => rows.map((row) => JSON.stringify(row)).sort()

async function compare(scenario: FakeScenario, options: Omit<NonNullable<Parameters<typeof runCompare>[1]>, 'log' | 'now'> = {}) {
  const lines: string[] = []
  const writes: FakeWrite[] = []
  const sql = fakeSql(scenario, writes)
  const summary = await runCompare(sql, { ...options, now: NOW, log: (line) => lines.push(line) })
  return { summary, lines, sql, writes }
}

describe('standings compare without the flag: what a dirty night leaves behind', () => {
  it('prints at most 20 differences of a window, in one line that a 300-character log cuts to one or two', async () => {
    const { expected } = mismatchScenario()
    const { summary, lines } = await compare(mismatchScenario().scenario)
    expect([summary.windows, summary.differing, summary.differingUserIds.length]).toEqual([WINDOWS, DIFFERING_WINDOWS, 28])
    const dirty = lines.map((line) => JSON.parse(line) as PlainLine).filter((line) => line.differing_users > 0)
    expect(dirty).toHaveLength(DIFFERING_WINDOWS)

    // Lost before any log: a season window has 31 differences of 28 users, the line holds 20.
    const season = dirty.filter((line) => line.window.startsWith('season:'))
    expect(season.map((line) => [line.differing_users, line.diffs.length])).toEqual([[28, COMPARE_SAMPLE_SIZE], [28, COMPARE_SAMPLE_SIZE]])
    const printed = dirty.reduce((sum, line) => sum + line.diffs.length, 0)
    expect(printed).toBe(DELTAS - 2 * (31 - COMPARE_SAMPLE_SIZE))
    expect(expected.filter((delta) => delta.window === 'season')).toHaveLength(31)

    // Lost in the log: all but one of the dirty lines are longer than the cron keeps, and what is
    // kept of a line is one or two complete differences. (With the user ids these lines once
    // carried it was one per window: the 9 of 48 of the real mismatch.)
    const dirtyLines = lines.filter((line) => (JSON.parse(line) as PlainLine).differing_users > 0)
    expect(dirtyLines.filter((line) => line.length > CRON_LINE_MAX)).toHaveLength(DIFFERING_WINDOWS - 1)
    expect(Math.max(...dirtyLines.map((line) => line.length))).toBeGreaterThan(7 * CRON_LINE_MAX)
    const kept = dirtyLines.map(cronLine)
    expect(kept.filter((line) => { try { JSON.parse(line); return false } catch { return true } })).toHaveLength(DIFFERING_WINDOWS - 1)
    const recovered = kept.map((line) => line.match(LEGACY_DIFF)?.length ?? 0)
    expect(recovered).toEqual([2, 2, 2, 2, 1, 2, 1, 1, 2, 1, 2])
    expect([recovered.reduce((sum, count) => sum + count, 0), DELTAS]).toEqual([18, 95])
  })

  it('names nobody: a user and a weekend event are aliases of the run, and a name is only "it differs"', async () => {
    const { scenario, expected, userIds } = mismatchScenario()
    const first = await compare(scenario)
    expectNoLeak(first.lines.join('\n'), 'lines without the flag')
    const windows = first.lines.map((line) => JSON.parse(line) as PlainLine)
    // The shape the lines always had: one per window, the two counts and the sample.
    expect(windows).toHaveLength(WINDOWS)
    for (const line of windows) expect(Object.keys(line)).toEqual(['window', 'differing_users', 'explained_users', 'diffs'])
    expect(windows.map((line) => line.window.replace(/e-[0-9a-f]{12}$/, 'e-*'))).toEqual(first.summary.windowNames.map((name) => name.replace(FIXTURE_EVENT_ID, 'e-*')))
    const diffs = windows.flatMap((line) => line.diffs.map((diff) => ({ ...diff, window: line.window })))
    for (const diff of diffs) {
      expect(Object.keys(diff).slice(0, 5)).toEqual(['check', 'userId', 'field', 'sql', 'standings'])
      expect(diff.check).toBe(diff.window)
      expect(diff.userId).toMatch(/^u-[0-9a-f]{12}$/)
    }
    expect(windows.find((line) => line.window.startsWith('weekend:'))?.window).toMatch(/^weekend:e-[0-9a-f]{12}$/)

    // One alias per user in every window of the run: 28 users, 28 aliases, and the user that
    // differs in both seasons, in the weekend and in competitions is one of them everywhere.
    const complete = plainCompareLines()
    // Every difference of the run, not only the samples: the same compare, collected window by window.
    const all: StandingsDiff[] = []
    await runCompare(fakeSql(scenario, []), { now: NOW, log: () => {}, diagnostic: { window: (_name, every) => {
      all.push(...every)
      return []
    } } })
    expect(all).toHaveLength(DELTAS)
    const aliases = new Map<string, Set<string>>()
    for (const diff of all) {
      const [line] = complete.window(diff.check, [diff], new Set())
      const alias = (JSON.parse(line) as PlainLine).diffs[0].userId
      aliases.set(diff.userId, (aliases.get(diff.userId) ?? new Set()).add(alias))
    }
    expect(aliases.size).toBe(userIds.length)
    expect([...aliases.values()].every((set) => set.size === 1)).toBe(true)
    expect(new Set([...aliases.values()].map((set) => [...set][0])).size).toBe(userIds.length)
    // ...and in the lines of the run itself: the user whose season total is 1035 is the one with 45 weekend points.
    const fifth = diffs.find((diff) => diff.window === windows[0].window && diff.field === 'total_points' && diff.sql === '1035')?.userId
    expect(fifth).toBe(diffs.find((diff) => diff.window.startsWith('weekend:') && diff.sql === '45')?.userId)
    expect(new Set(diffs.filter((diff) => diff.userId === fifth).map((diff) => diff.window)).size).toBeGreaterThanOrEqual(4)

    // The values are the ones of the compare, in its order; a name is left out and marked.
    const key = new Uint8Array(32).fill(7)
    const season = all.filter((diff) => diff.check === first.summary.windowNames[0])
    const [line] = plainCompareLines(key).window(first.summary.windowNames[0], season, new Set())
    expect((JSON.parse(line) as PlainLine).diffs).toEqual(season.slice(0, COMPARE_SAMPLE_SIZE).map((diff) => ({
      check: diff.check, userId: aliasOf(key, 'u', diff.userId), field: diff.field,
      ...(diff.field === 'display_name' ? { sql: null, standings: null, redacted: true } : { sql: diff.sql, standings: diff.standings }),
    })))
    expect(season.slice(0, COMPARE_SAMPLE_SIZE).map((diff) => diff.field)).toContain('display_name')
    expect(expected.filter((delta) => delta.field === 'display_name')).toHaveLength(1)
    const weekend = plainCompareLines(key).window(`weekend:${FIXTURE_EVENT_ID}`, [{ check: `weekend:${FIXTURE_EVENT_ID}`, userId: fixtureUserId(5), field: 'points', sql: '45', standings: '41' }], new Set())
    expect(weekend).toEqual([JSON.stringify({
      window: `weekend:${aliasOf(key, 'e', FIXTURE_EVENT_ID)}`, differing_users: 1, explained_users: 0,
      diffs: [{ check: `weekend:${aliasOf(key, 'e', FIXTURE_EVENT_ID)}`, userId: aliasOf(key, 'u', fixtureUserId(5)), field: 'points', sql: '45', standings: '41' }],
    })])
    // Anything that is not a number, a boolean or a presence is left out too, whatever the field.
    const odd = plainCompareLines(key).window('goals', [
      { check: 'goals', userId: fixtureUserId(1), field: 'club_name', sql: `${FIXTURE_NAME_MARKERS[0]} FC`, standings: '7' },
      { check: 'goals', userId: fixtureUserId(1), field: 'latest_result_id', sql: '3', standings: FIXTURE_EVENT_ID },
      { check: 'goals', userId: fixtureUserId(1), field: '(row)', sql: 'present', standings: 'missing' },
      { check: 'goals', userId: fixtureUserId(1), field: 'is_member', sql: 'true', standings: null },
    ], new Set())
    expectNoLeak(odd.join('\n'), 'odd values')
    expect((JSON.parse(odd[0]) as PlainLine).diffs.map((diff) => [diff.field, diff.sql, diff.standings, diff.redacted ?? false])).toEqual([
      ['club_name', null, null, true], ['latest_result_id', null, null, true], ['(row)', 'present', 'missing', false], ['is_member', 'true', null, false],
    ])

    // The key lives as long as the run: another run gives the same users other aliases.
    const second = await compare(scenario)
    const aliasesOf = (lines: string[]) => new Set(lines.flatMap((text) => (JSON.parse(text) as PlainLine).diffs.map((diff) => diff.userId)))
    expect([...aliasesOf(second.lines)].filter((alias) => aliasesOf(first.lines).has(alias))).toEqual([])
    expect(aliasesOf(second.lines).size).toBe(aliasesOf(first.lines).size)

    // The explained users of a window are counted, never listed.
    const explained = await compare(scenario, { explainedUsers: new Set(userIds) })
    expect(JSON.parse(explained.lines[0])).toEqual({ window: first.summary.windowNames[0], differing_users: 0, explained_users: 28, diffs: [] })
    expectNoLeak(explained.lines.join('\n'), 'explained lines')
  })

  it('prints the mismatch row, the number of users and the file of a dirty run, and no id', () => {
    const report = mismatchReport(FIXTURE_MISMATCH_ID, mismatchScenario().userIds, IDS_FILE)
    expect(report).toEqual({ mismatch: FIXTURE_MISMATCH_ID, differing_users: 28, differing_user_ids_file: 'standings-compare-mismatch-10.txt' })
    expectNoLeak(JSON.stringify(report), 'mismatch line')
    expect(mismatchReport(FIXTURE_MISMATCH_ID, mismatchScenario().userIds, null).differing_user_ids_file).toBeNull()
  })
})

describe('standings compare --diagnostic-dir: every difference, kept in a private file', () => {
  it('keeps all the deltas by window, field and alias, and prints only counts', async () => {
    const { scenario, expected, userIds } = mismatchScenario()
    const dir = freshDir()
    const diagnostic = await openCompareDiagnostic(dir, { ...META, sources: await comparatorSources() })
    const { summary, lines } = await compare(scenario, { diagnostic })
    const now = new Date('2026-11-30T07:51:07.391Z')
    const last = await diagnostic.finish(DIRTY, now)
    const output = [...lines, last]

    // The terminal: counts only, every line whole in a 300-character log.
    for (const line of output) {
      expect(line.length, line).toBeLessThanOrEqual(CRON_LINE_MAX)
      expect(cronLine(line)).toBe(line)
      expect(() => JSON.parse(line)).not.toThrow()
    }
    expectNoLeak(output.join('\n'), 'terminal')
    const windowLines = lines.map((line) => JSON.parse(line) as Record<string, unknown>)
    expect(windowLines.filter((line) => !('field' in line))).toHaveLength(WINDOWS)
    expect(windowLines.filter((line) => !('field' in line)).reduce((sum, line) => sum + Number(line.deltas), 0)).toBe(DELTAS)
    expect(windowLines.filter((line) => 'field' in line).reduce((sum, line) => sum + Number(line.deltas), 0)).toBe(DELTAS)
    expect(windowLines.filter((line) => String(line.window).startsWith('season:') && 'field' in line).slice(0, 4)).toEqual([
      { window: expect.any(String), field: '(row)', deltas: 2, differing_users: 2 },
      { window: expect.any(String), field: 'display_name', deltas: 1, differing_users: 1 },
      { window: expect.any(String), field: 'titles', deltas: 2, differing_users: 2 },
      { window: expect.any(String), field: 'total_points', deltas: 26, differing_users: 26 },
    ])
    // The event of the weekend window is an alias, the same in the terminal and in the file.
    const key = aliasKeyOf(dir)
    expect(windowLines.filter((line) => String(line.window).startsWith('weekend:'))[0].window).toBe(`weekend:${aliasOf(key, 'e', FIXTURE_EVENT_ID)}`)

    // The file: one, private, whole, named in the last line with its size and hash.
    const [name, ...others] = exportsIn(dir)
    expect(others).toEqual([])
    expect(name).toBe(diagnosticFileName(now, name.slice(-13, -5)))
    expect(name).toMatch(/^standings-compare-diagnostic-20261130T075107Z-[0-9a-f]{8}\.json$/)
    const text = readFileSync(join(dir, name), 'utf8')
    expect(JSON.parse(last)).toEqual({
      diagnostic_export: 'written', file: name, bytes: Buffer.byteLength(text), sha256: createHash('sha256').update(text).digest('hex'),
      deltas: DELTAS, windows: DIFFERING_WINDOWS, removed: 0, kept: 1,
    })
    expect([mode(dir), mode(join(dir, name)), mode(join(dir, DIAGNOSTIC_ALIAS_KEY_FILE))]).toEqual([0o700, 0o600, 0o600])
    expect(readdirSync(dir).sort()).toEqual([DIAGNOSTIC_ALIAS_KEY_FILE, name].sort())

    // Not truncated: all 95 deltas, each with its window, field, alias and the two values.
    const document = readExport(dir, name)
    expect(document.deltas).toHaveLength(DELTAS)
    expect(document.deltas_count).toBe(DELTAS)
    expect(sorted(document.deltas)).toEqual(sorted(exportedDeltas(expected, document, key)))
    expect(document.summary).toEqual({
      windows: WINDOWS, differing_windows: DIFFERING_WINDOWS, deltas: DELTAS, differing_users: userIds.length, explained_deltas: 0, explained_users: 0,
    })
    // window_names[position] of the mismatch row is the window's full name.
    expect(document.windows.map((window) => window.position)).toEqual(summary.windowNames.map((_, index) => index + 1))
    for (const window of document.windows) expect(window.window).toBe(windowLabel(key, summary.windowNames[window.position - 1]))
    expect(document.windows.filter((window) => window.deltas > 0)).toHaveLength(summary.differing)
    expect(document.windows.find((window) => window.window === 'competition:copadobrasil')).toMatchObject({ differing_users: 8, deltas: 8, by_field: { total: 8 } })

    // Time, versions and outcome of the run.
    expect(document).toMatchObject({
      kind: 'standings-compare-diagnostic', schema_version: DIAGNOSTIC_SCHEMA_VERSION, generated_at: now.toISOString(),
      run_id: name.slice(-13, -5), formula_version: MP_SCORING_FORMULA_VERSION, legacy_schema: 'public',
      alias: { scheme: 'hmac-sha256', hex: 12 },
      outcome: { complete: true, exit_code: 1, mismatch: FIXTURE_MISMATCH_ID, release: null },
    })
    for (const [path, hash] of Object.entries(document.sources)) {
      expect(hash, path).toBe(createHash('sha256').update(readFileSync(path)).digest('hex'))
    }
    expect(Object.keys(document.sources)).toEqual(expect.arrayContaining([
      'scripts/mp-refactor/standings-compare.ts', 'supabase/functions/_shared/mpSettlement/compare.ts',
    ]))

    // No leak in the file either: aliases for users and events, and a name is only "it differs".
    expectNoLeak(text, 'export')
    expect(text).not.toContain(readFileSync(join(dir, DIAGNOSTIC_ALIAS_KEY_FILE), 'utf8').trim())
    expect(document.deltas.filter((delta) => delta.field === 'display_name')).toEqual([
      expect.objectContaining({ sql: null, standings: null, redacted: true }),
      expect.objectContaining({ sql: null, standings: null, redacted: true }),
    ])
  })

  it('gives a user the same alias in every window and in every export of the directory', async () => {
    const { scenario } = mismatchScenario()
    const dir = freshDir()
    const names: string[] = []
    for (const at of ['2026-11-29T07:00:00Z', '2026-11-30T07:00:00Z']) {
      const diagnostic = await openCompareDiagnostic(dir, META)
      await compare(scenario, { diagnostic })
      names.push((JSON.parse(await diagnostic.finish(DIRTY, new Date(at))) as { file: string }).file)
    }
    expect(exportsIn(dir)).toEqual(names)
    const [first, second] = names.map((name) => readExport(dir, name))
    expect(second.alias).toEqual(first.alias)
    expect(second.deltas).toEqual(first.deltas)
    // User 5 differs in both seasons, in the weekend and in competitions: one alias everywhere.
    const alias = aliasOf(aliasKeyOf(dir), 'u', fixtureUserId(5))
    expect(alias).toMatch(/^u-[0-9a-f]{12}$/)
    expect(new Set(first.deltas.filter((delta) => delta.user === alias).map((delta) => delta.window)).size).toBeGreaterThanOrEqual(4)
    // Postgres prints a uuid in lower case; an id typed in upper case is the same user.
    expect(aliasOf(aliasKeyOf(dir), 'u', 'ABCDEF12-3456-4ABC-8DEF-0123456789AB')).toBe(aliasOf(aliasKeyOf(dir), 'u', 'abcdef12-3456-4abc-8def-0123456789ab'))
    expect(new Set(first.deltas.map((delta) => delta.user)).size).toBe(28)

    // Two users whose aliases would be equal get longer ones: with one hex digit, 28 users collide.
    const windows = [{ label: 'goals', position: 1, explainedUsers: new Set<string>(), diffs: Array.from({ length: 28 }, (_, index) => (
      { check: 'goals', userId: fixtureUserId(index), field: 'total', sql: '2', standings: '1' })) }]
    const short = buildDiagnosticExport({ generatedAt: NOW, runId: '00000000', key: aliasKeyOf(dir), keyId: 'k', meta: META, outcome: DIRTY, windows, aliasHex: 1 })
    expect(short.alias.hex).toBeGreaterThan(1)
    expect(short.alias.hex % 4).toBe(1)
    expect(new Set(short.deltas.map((delta) => delta.user)).size).toBe(28)
    expect(short.deltas.every((delta) => delta.user.length === 2 + short.alias.hex)).toBe(true)

    // Another directory has another key: the aliases of one say nothing in the other.
    const other = freshDir()
    const diagnostic = await openCompareDiagnostic(other, META)
    await compare(scenario, { diagnostic })
    const third = readExport(other, (JSON.parse(await diagnostic.finish(DIRTY)) as { file: string }).file)
    expect(third.alias.key_id).not.toBe(first.alias.key_id)
    expect(third.deltas.map((delta) => delta.user)).not.toContain(alias)
    expect(third.summary).toEqual(first.summary)
  })

  it('never writes a value that is not a number, a boolean or a presence, nor a raw window name', async () => {
    const dir = freshDir()
    const diagnostic = await openCompareDiagnostic(dir, META)
    const user = fixtureUserId(1)
    const diffs: StandingsDiff[] = [
      { check: 'x', userId: user, field: 'total', sql: '12', standings: '-3.5' },
      { check: 'x', userId: user, field: 'is_member', sql: 'true', standings: 'false' },
      { check: 'x', userId: user, field: 'passport_level', sql: null, standings: '4' },
      { check: 'x', userId: user, field: 'club_name', sql: `${FIXTURE_NAME_MARKERS[0]} FC`, standings: '7' },
      { check: 'x', userId: user, field: 'latest_result_id', sql: '3', standings: FIXTURE_EVENT_ID },
      { check: 'x', userId: user, field: 'display_name', sql: '12', standings: '13' },
      { check: 'x', userId: user, field: `odd field ${FIXTURE_EVENT_ID}`, sql: '1', standings: '2' },
    ]
    const lines = diagnostic.window(`competition:${FIXTURE_NAME_MARKERS[0]} ${fixtureUserId(9)} /etc/passwd`, diffs, new Set())
    // A name of any length is one bounded label.
    lines.push(...diagnostic.window(`competition:${'x'.repeat(5000)}`, diffs, new Set()))
    const last = await diagnostic.finish(DIRTY)
    const text = readFileSync(join(dir, (JSON.parse(last) as { file: string }).file), 'utf8')
    for (const output of [lines.join('\n'), last, text]) {
      expect(output).not.toMatch(UUID)
      expect(output).not.toContain('Sintetico FC')
      expect(output).not.toContain('/etc/passwd')
    }
    for (const line of lines) expect(line.length).toBeLessThanOrEqual(CRON_LINE_MAX)
    const document = JSON.parse(text) as DiagnosticExport
    const byField = Object.fromEntries(document.deltas.map((delta) => [delta.field, [delta.sql, delta.standings, delta.redacted ?? false]]))
    expect(byField).toMatchObject({
      total: ['12', '-3.5', false],
      is_member: ['true', 'false', false],
      passport_level: [null, '4', false],
      club_name: [null, null, true],
      latest_result_id: [null, null, true],
      display_name: [null, null, true],
    })
    expect(document.deltas).toHaveLength(2 * diffs.length)
    expect(document.windows[0].window).toMatch(/^competition:[A-Za-z0-9_:.-]{1,68}$/)
    expect(document.windows[1].window).toBe(`competition:${'x'.repeat(68)}`)
  })
})

describe('standings compare --diagnostic-dir: nothing the gate reads changes', () => {
  it('returns the same summary and records the same mismatch row as a run without the flag', async () => {
    const plain = await compare(mismatchScenario().scenario)
    const diagnostic = await openCompareDiagnostic(freshDir(), META)
    const flagged = await compare(mismatchScenario().scenario, { diagnostic })
    expect(flagged.summary).toEqual(plain.summary)
    expect(flagged.summary.differingUserIds).toEqual(mismatchScenario().userIds)
    // The summary line of the entry point is built from these three numbers.
    expect([flagged.summary.windows, flagged.summary.differing, flagged.summary.explainedUsers]).toEqual([WINDOWS, DIFFERING_WINDOWS, 0])
    expect(await recordMismatch(flagged.sql, flagged.summary, 'public')).toBe(FIXTURE_MISMATCH_ID)
    expect(await recordMismatch(plain.sql, plain.summary, 'public')).toBe(FIXTURE_MISMATCH_ID)
    await diagnostic.finish(DIRTY)
    // The compare read nothing new and the export wrote nothing to the database.
    expect(flagged.writes).toEqual(plain.writes)
    expect(flagged.writes).toHaveLength(1)
    expect(JSON.parse(String(flagged.writes[0].params[4]))).toEqual(mismatchScenario().userIds)
  })

  it('records the same release when every difference is explained, and keeps the explained deltas', async () => {
    const { scenario, expected, userIds } = mismatchScenario()
    const explainedUsers = new Set(userIds)
    const plain = await compare(scenario, { explainedUsers })
    const dir = freshDir()
    const diagnostic = await openCompareDiagnostic(dir, META)
    const flagged = await compare(scenario, { explainedUsers, diagnostic })
    expect(flagged.summary).toEqual(plain.summary)
    expect([flagged.summary.differing, flagged.summary.explainedUsers]).toEqual([0, 28])
    for (const run of [plain, flagged]) {
      expect(await recordRelease(run.sql, withExplainedUsers(run.summary, userIds), { legacySchema: 'public', note: 'synthetic' })).toBe(FIXTURE_RELEASE_ID)
    }
    expect(flagged.writes).toEqual(plain.writes)
    const last = JSON.parse(await diagnostic.finish({ complete: true, exitCode: 0, mismatch: null, release: FIXTURE_RELEASE_ID })) as { file: string; windows: number }
    expect(last.windows).toBe(0)
    expectNoLeak(flagged.lines.join('\n'), 'terminal')
    expect(JSON.parse(flagged.lines[0])).toEqual({ window: expect.stringMatching(/^season:/), differing_users: 0, explained_users: 28, deltas: 0, explained_deltas: 31 })
    const document = readExport(dir, last.file)
    expect(sorted(document.deltas)).toEqual(sorted(exportedDeltas(expected, document, aliasKeyOf(dir), true)))
    expect(document.summary).toMatchObject({ differing_windows: 0, deltas: 0, differing_users: 0, explained_deltas: DELTAS, explained_users: 28 })
    expect(document.outcome).toEqual({ complete: true, exit_code: 0, mismatch: null, release: FIXTURE_RELEASE_ID })
  })

  it('writes no file on a clean night', async () => {
    const dir = freshDir()
    const diagnostic = await openCompareDiagnostic(dir, META)
    const plain = await compare(cleanScenario())
    const flagged = await compare(cleanScenario(), { diagnostic })
    expect(flagged.summary).toEqual(plain.summary)
    expect(flagged.summary.differing).toBe(0)
    expect(JSON.parse(await diagnostic.finish({ complete: true, exitCode: 0, mismatch: null, release: FIXTURE_RELEASE_ID })))
      .toEqual({ diagnostic_export: 'none', deltas: 0, removed: 0, kept: 0 })
    expect(readdirSync(dir)).toEqual([DIAGNOSTIC_ALIAS_KEY_FILE])
  })

  it('reads the flag without touching the others, and never refuses it', () => {
    expect(parseCompareArgs([])).not.toHaveProperty('diagnosticDir', expect.anything())
    expect(parseCompareArgs(['--diagnostic-dir', '/var/lib/x'])).toEqual({ seasons: undefined, explainedUsers: new Set(), note: undefined, diagnosticDir: '/var/lib/x' })
    expect(parseCompareArgs(['--seasons', '3', '--diagnostic-dir', 'relative', '--explained-users', 'a', '--note', 'why', '--mismatch-ids-file', 'ids.txt']))
      .toEqual({ seasons: 3, explainedUsers: new Set(['a']), note: 'why', mismatchIdsFile: 'ids.txt', diagnosticDir: 'relative' })
    // A flag with no value is still the flag: the directory is refused later, the compare runs.
    expect(parseCompareArgs(['--diagnostic-dir'])).toMatchObject({ diagnosticDir: '' })
    // The refusals of the other flags are the same with it.
    expect(parseCompareArgs(['--diagnostic-dir', '/x', '--seasons', '1'])).toEqual(parseCompareArgs(['--seasons', '1']))
    expect(parseCompareArgs(['--diagnostic-dir', '/x', '--note', 'why'])).toEqual(parseCompareArgs(['--note', 'why']))
  })

  it('names no id and no path in the lines of a dirty run', () => {
    const ids = Array.from({ length: 27 }, (_, index) => fixtureUserId(index))
    const report = mismatchReport(FIXTURE_MISMATCH_ID, ids, join(root, 'ids.txt'))
    // Where the ids file went is a word, never its path.
    for (const place of ['diagnostic-dir', 'mismatch-ids-file', 'working-directory'] as const) {
      expect(aggregateMismatchReport(report, place)).toEqual({
        mismatch: FIXTURE_MISMATCH_ID, differing_users: 27, differing_user_ids_file_written: true, differing_user_ids_file_in: place,
      })
    }
    expect(aggregateMismatchReport(mismatchReport(FIXTURE_MISMATCH_ID, ids, null), 'diagnostic-dir')).toEqual({
      mismatch: FIXTURE_MISMATCH_ID, differing_users: 27, differing_user_ids_file_written: false, differing_user_ids_file_in: null,
    })
    for (const line of [JSON.stringify(aggregateMismatchReport(report, 'diagnostic-dir')), AGGREGATE_MISMATCH_HINT, aggregateIdsFileWarning(FIXTURE_MISMATCH_ID)]) {
      expectNoLeak(line, 'dirty run')
      expect(line.length).toBeLessThanOrEqual(CRON_LINE_MAX)
    }
  })

  it('does not read the write flag, a remote flag or the database', () => {
    const source = readFileSync('scripts/mp-refactor/standings-compare-diagnostic.ts', 'utf8')
    for (const text of ['MP_STANDINGS_WRITE', 'standingsWriteMode', 'remoteFlag', 'sql.', '.unsafe(', 'env.get', 'process.env', 'console.']) {
      expect(source, text).not.toContain(text)
    }
    expect(readFileSync('scripts/mp-refactor/standings-compare.ts', 'utf8')).not.toContain('MP_STANDINGS_WRITE')
  })
})

describe('standings compare --diagnostic-dir: a directory it will not write to', () => {
  const diffs: StandingsDiff[] = [{ check: 'x', userId: fixtureUserId(1), field: 'total', sql: '2', standings: '1' }]

  async function refusal(path: string): Promise<unknown> {
    expect(await prepareDiagnosticDir(path)).toEqual({ refused: expect.any(String) })
    const diagnostic = await openCompareDiagnostic(path, META)
    // The terminal lines are the same counts as with a good directory.
    expect(diagnostic.window('goals', diffs, new Set())).toEqual([
      JSON.stringify({ window: 'goals', differing_users: 1, explained_users: 0, deltas: 1, explained_deltas: 0 }),
      JSON.stringify({ window: 'goals', field: 'total', deltas: 1, differing_users: 1 }),
    ])
    const line = await diagnostic.finish(DIRTY)
    expectNoLeak(line, 'refusal')
    return JSON.parse(line)
  }

  it('refuses a relative path, a git work tree, a link, a file and an open directory, and creates nothing there', async () => {
    expect(await refusal('')).toEqual({ diagnostic_export: 'refused', reason: 'not-absolute', deltas: 1 })
    expect(await refusal('diagnostics/out')).toMatchObject({ reason: 'not-absolute' })
    expect(existsSync('diagnostics')).toBe(false)

    // A repository, a worktree (.git is a file there) and this checkout, ignored folder or not.
    mkdirSync(join(root, 'repo', '.git'), { recursive: true })
    mkdirSync(join(root, 'repo', 'sub'))
    mkdirSync(join(root, 'worktree'))
    writeFileSync(join(root, 'worktree', '.git'), 'gitdir: elsewhere\n')
    for (const path of [join(root, 'repo', 'deep', 'out'), join(root, 'repo'), join(root, 'repo', '.git', 'out'), join(root, 'worktree', 'out')]) {
      expect(await refusal(path), path).toMatchObject({ reason: 'inside-git' })
    }
    expect(readdirSync(join(root, 'repo')).sort()).toEqual(['.git', 'sub'])
    expect(readdirSync(join(root, 'repo', '.git'))).toEqual([])
    expect(readdirSync(join(root, 'worktree'))).toEqual(['.git'])
    if (existsSync('.git')) {
      expect(await refusal(IN_REPO)).toMatchObject({ reason: 'inside-git' })
      expect(existsSync(IN_REPO)).toBe(false)
    }

    const real = freshDir()
    mkdirSync(real, { mode: 0o700 })
    const linked = freshDir()
    symlinkSync(real, linked)
    expect(await refusal(linked)).toMatchObject({ reason: 'symlink' })
    // ...also behind a link into a repository, where no .git is in sight from the link's own path.
    const intoRepo = freshDir()
    symlinkSync(join(root, 'repo', 'sub'), intoRepo)
    expect(await refusal(join(intoRepo, 'out'))).toMatchObject({ reason: 'inside-git' })
    expect(readdirSync(join(root, 'repo', 'sub'))).toEqual([])

    const file = freshDir()
    writeFileSync(file, 'not a directory')
    expect(await refusal(file)).toMatchObject({ reason: 'not-a-directory' })
    expect(readFileSync(file, 'utf8')).toBe('not a directory')

    for (const open of [0o755, 0o750, 0o701]) {
      const dir = freshDir()
      mkdirSync(dir)
      chmodSync(dir, open)
      expect(await refusal(dir), open.toString(8)).toMatchObject({ reason: 'mode' })
      expect([mode(dir), readdirSync(dir)]).toEqual([open, []])
    }
    expect(readdirSync(real)).toEqual([])
  })

  it('refuses an alias key that others can read or that is not a key', async () => {
    // A good key somewhere else, behind a link: still not this directory's key.
    writeFileSync(join(root, 'elsewhere.key'), `${'ab'.repeat(32)}\n`, { mode: 0o600 })
    for (const spoil of [
      (path: string) => chmodSync(path, 0o644),
      (path: string) => chmodSync(path, 0o640),
      (path: string) => writeFileSync(path, 'not a key\n'),
      (path: string) => writeFileSync(path, `${'ab'.repeat(31)}\n`),
      (path: string) => {
        rmSync(path)
        // Where a link has a mode of its own (macOS), a private one: it is refused for being a link.
        const umask = process.umask(0o077)
        try {
          symlinkSync(join(root, 'elsewhere.key'), path)
        } finally {
          process.umask(umask)
        }
      },
    ]) {
      const dir = freshDir()
      expect(await prepareDiagnosticDir(dir)).toMatchObject({ keyId: expect.stringMatching(/^[0-9a-f]{8}$/) })
      spoil(join(dir, DIAGNOSTIC_ALIAS_KEY_FILE))
      expect(await refusal(dir)).toMatchObject({ diagnostic_export: 'refused', deltas: 1 })
      expect(exportsIn(dir)).toEqual([])
    }
  })

  it('says failed, with a code and no path, when the export cannot be written', async () => {
    const dir = freshDir()
    const diagnostic = await openCompareDiagnostic(dir, META)
    const flagged = await compare(mismatchScenario().scenario, { diagnostic })
    const plain = await compare(mismatchScenario().scenario)
    chmodSync(dir, 0o500)
    try {
      const line = await diagnostic.finish(DIRTY)
      expectNoLeak(line, 'failure')
      expect(JSON.parse(line)).toEqual({ diagnostic_export: 'failed', reason: 'io-EACCES', deltas: DELTAS })
    } finally {
      chmodSync(dir, 0o700)
    }
    expect(readdirSync(dir)).toEqual([DIAGNOSTIC_ALIAS_KEY_FILE])
    expect(flagged.summary).toEqual(plain.summary)
  })

  it('never replaces a file, and leaves no partial file behind', async () => {
    const target = await prepareDiagnosticDir(freshDir()) as DiagnosticDir
    const name = diagnosticFileName(new Date(NOW), '0123abcd')
    expect(await writeDiagnosticFile(target, name, 'first\n')).toEqual({ bytes: 6, sha256: createHash('sha256').update('first\n').digest('hex') })
    await expect(writeDiagnosticFile(target, name, 'second\n')).rejects.toMatchObject({ code: 'EEXIST' })
    expect(readFileSync(join(target.dir, name), 'utf8')).toBe('first\n')
    // Only names of an export, directly in the directory.
    for (const bad of ['../escape.json', 'notes.json', `sub/${name}`, name.replace('.json', '.txt')]) {
      await expect(writeDiagnosticFile(target, bad, 'x'), bad).rejects.toMatchObject({ code: 'EINVAL' })
    }
    expect(readdirSync(target.dir).sort()).toEqual([DIAGNOSTIC_ALIAS_KEY_FILE, name].sort())
    expect(existsSync(join(root, 'escape.json'))).toBe(false)
  })
})

describe('standings compare --diagnostic-dir: the ids file of a dirty run', () => {
  it('goes into the directory, private and whole, under the name the run always gave it', async () => {
    const dir = freshDir()
    const diagnostic = await openCompareDiagnostic(dir, META)
    const { userIds } = mismatchScenario()
    const file = diagnostic.mismatchIdsFile(FIXTURE_MISMATCH_ID)
    expect(file?.path).toBe(join(dir, IDS_FILE))
    expect(existsSync(join(dir, IDS_FILE))).toBe(false)
    const umask = process.umask(0)
    try {
      await file?.write(`${userIds.join('\n')}\n`)
    } finally {
      process.umask(umask)
    }
    expect(readFileSync(join(dir, IDS_FILE), 'utf8')).toBe(`${userIds.join('\n')}\n`)
    expect([mode(dir), mode(join(dir, IDS_FILE))]).toEqual([0o700, 0o600])
    expect(readdirSync(dir).sort()).toEqual([DIAGNOSTIC_ALIAS_KEY_FILE, IDS_FILE].sort())
    // The list of a mismatch row is one: written again, it takes the place of the file, whole.
    await file?.write('again\n')
    expect(readFileSync(join(dir, IDS_FILE), 'utf8')).toBe('again\n')
    expect([mode(join(dir, IDS_FILE)), readdirSync(dir).length]).toEqual([0o600, 2])
    // A link under that name is replaced, not followed.
    const outside = join(root, 'ids-outside.txt')
    writeFileSync(outside, 'outside')
    rmSync(join(dir, IDS_FILE))
    symlinkSync(outside, join(dir, IDS_FILE))
    await file?.write('third\n')
    expect([readFileSync(outside, 'utf8'), readFileSync(join(dir, IDS_FILE), 'utf8'), lstatSync(join(dir, IDS_FILE)).isFile()]).toEqual(['outside', 'third\n', true])
    // The export and its clean-up leave it there.
    await compare(mismatchScenario().scenario, { diagnostic })
    expect(JSON.parse(await diagnostic.finish(DIRTY))).toMatchObject({ diagnostic_export: 'written', removed: 0, kept: 1 })
    expect(readFileSync(join(dir, IDS_FILE), 'utf8')).toBe('third\n')
  })

  it('writes only the name of an ids file, directly in the directory, and never over the alias key', async () => {
    const target = await prepareDiagnosticDir(freshDir()) as DiagnosticDir
    const key = readFileSync(join(target.dir, DIAGNOSTIC_ALIAS_KEY_FILE), 'utf8')
    for (const bad of [
      DIAGNOSTIC_ALIAS_KEY_FILE, '../standings-compare-mismatch-10.txt', 'sub/standings-compare-mismatch-10.txt', 'standings-compare-mismatch-.txt',
      'standings-compare-mismatch-abc.txt', 'standings-compare-mismatch-10.txt.bak', 'standings-compare-mismatch-10.json', 'ids.txt',
      diagnosticFileName(new Date(NOW), '0123abcd'), `standings-compare-mismatch-${'1'.repeat(20)}.txt`,
    ]) {
      await expect(writeMismatchIdsFile(target, bad, 'x'), bad).rejects.toMatchObject({ code: 'EINVAL' })
    }
    expect(readdirSync(target.dir)).toEqual([DIAGNOSTIC_ALIAS_KEY_FILE])
    expect(readFileSync(join(target.dir, DIAGNOSTIC_ALIAS_KEY_FILE), 'utf8')).toBe(key)
    expect(existsSync(join(root, 'standings-compare-mismatch-10.txt'))).toBe(false)
    // A name the write cannot take (a directory is there): an error, and no temporary file left.
    mkdirSync(join(target.dir, IDS_FILE))
    await expect(writeMismatchIdsFile(target, IDS_FILE, 'x')).rejects.toMatchObject({ code: expect.stringMatching(/^E[A-Z]+$/) })
    expect(readdirSync(target.dir).sort()).toEqual([DIAGNOSTIC_ALIAS_KEY_FILE, IDS_FILE].sort())
    // An id that is not the number of a row has no file in the directory.
    const diagnostic = await openCompareDiagnostic(target.dir, META)
    for (const id of ['', 'abc', '../10', fixtureUserId(1)]) expect(diagnostic.mismatchIdsFile(id), id).toBeNull()
  })

  it('stays out of a directory the diagnostic refused', async () => {
    const dir = freshDir()
    mkdirSync(dir)
    chmodSync(dir, 0o755)
    const diagnostic = await openCompareDiagnostic(dir, META)
    expect(diagnostic.mismatchIdsFile(FIXTURE_MISMATCH_ID)).toBeNull()
    expect(readdirSync(dir)).toEqual([])
  })
})

describe('standings compare --diagnostic-dir: retention', () => {
  const now = new Date(NOW)
  const daysAgo = (days: number, id = '00000000') => diagnosticFileName(new Date(now.getTime() - days * 86_400_000), id)

  it('keeps 14 days, 30 files and 256 MiB', () => {
    expect([DIAGNOSTIC_KEEP_DAYS, DIAGNOSTIC_KEEP_FILES, DIAGNOSTIC_KEEP_BYTES, DIAGNOSTIC_TEMP_MAX_AGE_MS]).toEqual([14, 30, 256 * 1024 * 1024, 3_600_000])
    expect(DIAGNOSTIC_LIMITS).toEqual({ keepDays: 14, keepFiles: 30, keepBytes: 256 * 1024 * 1024, tempMaxAgeMs: 3_600_000 })
  })

  it('removes the exports past 14 days and old temporary files, and nothing else', async () => {
    const target = await prepareDiagnosticDir(freshDir()) as DiagnosticDir
    const outside = freshDir()
    mkdirSync(outside)
    writeFileSync(join(outside, daysAgo(40)), 'outside')
    writeFileSync(join(outside, 'precious.txt'), 'precious')
    const put = (name: string, text = 'x') => writeFileSync(join(target.dir, name), text, { mode: 0o600 })

    const fresh = [daysAgo(0), daysAgo(1), daysAgo(13.9)]
    const expired = [daysAgo(14.1), daysAgo(15), daysAgo(400)]
    for (const name of [...fresh, ...expired]) put(name)
    // What must stay whatever its age: other names, links, directories, the key.
    const stays = [
      'notes.txt', daysAgo(30).replace('.json', '.json.bak'), `copy-of-${daysAgo(30)}`,
      daysAgo(30).replace('00000000.json', 'zzzzzzzz.json'), 'standings-compare-diagnostic-20261301T000000Z-00000000.json',
      'standings-compare-diagnostic-20260101T000000Z-00000000.JSON', '.hidden',
      'standings-compare-mismatch-abc.txt', 'standings-compare-mismatch-7.txt.bak', 'copy-of-standings-compare-mismatch-7.txt', 'standings-compare-mismatch-7.TXT',
    ]
    for (const name of stays) put(name)
    const longAgo = new Date(now.getTime() - 400 * 86_400_000)
    for (const name of [...stays, DIAGNOSTIC_ALIAS_KEY_FILE]) utimesSync(join(target.dir, name), longAgo, longAgo)
    // The ids file of a dirty run leaves 14 days after it was written; a newer one stays.
    const at = (days: number) => new Date(now.getTime() - days * 86_400_000)
    const idsFresh = ['standings-compare-mismatch-10.txt', 'standings-compare-mismatch-9.txt']
    const idsExpired = ['standings-compare-mismatch-8.txt', 'standings-compare-mismatch-1.txt']
    for (const name of [...idsFresh, ...idsExpired]) put(name)
    utimesSync(join(target.dir, idsFresh[1]), at(13.9), at(13.9))
    utimesSync(join(target.dir, idsExpired[0]), at(14.1), at(14.1))
    utimesSync(join(target.dir, idsExpired[1]), at(400), at(400))
    // ...unless it is not a file of ours: a link and a directory under that name stay.
    symlinkSync(join(outside, 'precious.txt'), join(target.dir, 'standings-compare-mismatch-6.txt'))
    mkdirSync(join(target.dir, 'standings-compare-mismatch-5.txt'))
    utimesSync(join(target.dir, 'standings-compare-mismatch-5.txt'), longAgo, longAgo)
    symlinkSync(join(outside, 'precious.txt'), join(target.dir, daysAgo(31)))
    symlinkSync(outside, join(target.dir, daysAgo(32)))
    mkdirSync(join(target.dir, daysAgo(33)))
    writeFileSync(join(target.dir, daysAgo(33), daysAgo(34)), 'nested')
    // Temporary files: the one of a run that died an hour ago leaves, a running one stays.
    const oldTemp = `.${daysAgo(0, '11111111')}.tmp-0a0b0c0d`
    const liveTemp = `.${daysAgo(0, '22222222')}.tmp-0a0b0c0d`
    const oldKeyTemp = `.${DIAGNOSTIC_ALIAS_KEY_FILE}.tmp-0a0b0c0d`
    const oldIdsTemp = '.standings-compare-mismatch-10.txt.tmp-0a0b0c0d'
    const liveIdsTemp = '.standings-compare-mismatch-11.txt.tmp-0a0b0c0d'
    for (const name of [oldTemp, liveTemp, oldKeyTemp, oldIdsTemp, liveIdsTemp, '.other.tmp-0a0b0c0d']) put(name)
    const twoHoursAgo = new Date(now.getTime() - 2 * 3_600_000)
    for (const name of [oldTemp, oldKeyTemp, oldIdsTemp, '.other.tmp-0a0b0c0d']) utimesSync(join(target.dir, name), twoHoursAgo, twoHoursAgo)
    for (const name of [liveTemp, liveIdsTemp]) utimesSync(join(target.dir, name), now, now)
    const before = readdirSync(target.dir)

    // Files of another user are not this run's to remove.
    expect(await cleanDiagnosticDir({ dir: target.dir, uid: target.uid + 1 }, now)).toEqual({ removed: 0, kept: 0, failed: 0 })
    expect(readdirSync(target.dir)).toEqual(before)

    expect(await cleanDiagnosticDir(target, now)).toEqual({ removed: expired.length + idsExpired.length + 3, kept: fresh.length, failed: 0 })
    const after = readdirSync(target.dir)
    expect(before.filter((name) => !after.includes(name)).sort()).toEqual([...expired, ...idsExpired, oldTemp, oldKeyTemp, oldIdsTemp].sort())
    expect(after).toEqual(expect.arrayContaining([
      ...fresh, ...stays, ...idsFresh, liveTemp, liveIdsTemp, '.other.tmp-0a0b0c0d', DIAGNOSTIC_ALIAS_KEY_FILE,
      'standings-compare-mismatch-6.txt', 'standings-compare-mismatch-5.txt',
    ]))
    expect(lstatSync(join(target.dir, 'standings-compare-mismatch-6.txt')).isSymbolicLink()).toBe(true)
    // The links are still links, and what they point to was not followed.
    expect(lstatSync(join(target.dir, daysAgo(31))).isSymbolicLink()).toBe(true)
    expect(lstatSync(join(target.dir, daysAgo(32))).isSymbolicLink()).toBe(true)
    expect(readFileSync(join(outside, 'precious.txt'), 'utf8')).toBe('precious')
    expect(readdirSync(outside).sort()).toEqual([daysAgo(40), 'precious.txt'].sort())
    expect(readdirSync(join(target.dir, daysAgo(33)))).toEqual([daysAgo(34)])
    // A second pass has nothing to do.
    expect(await cleanDiagnosticDir(target, now)).toEqual({ removed: 0, kept: fresh.length, failed: 0 })
    expect(readdirSync(target.dir)).toEqual(after)
  })

  it('keeps the 30 newest files, and the newest ones under the byte limit, never the one just written', async () => {
    const target = await prepareDiagnosticDir(freshDir()) as DiagnosticDir
    const names = Array.from({ length: 36 }, (_, index) => diagnosticFileName(new Date(now.getTime() - index * 3_600_000), '00000000'))
    for (const name of names) writeFileSync(join(target.dir, name), 'x'.repeat(100), { mode: 0o600 })
    expect(await cleanDiagnosticDir(target, now, names[0])).toEqual({ removed: 6, kept: 30, failed: 0 })
    expect(exportsIn(target.dir)).toEqual(names.slice(0, 30).sort())

    // 30 files of 100 bytes under a 1000-byte limit: the 10 newest stay.
    const small = { ...DIAGNOSTIC_LIMITS, keepBytes: 1000 }
    expect(await cleanDiagnosticDir(target, now, names[0], small)).toEqual({ removed: 20, kept: 10, failed: 0 })
    expect(exportsIn(target.dir)).toEqual(names.slice(0, 10).sort())

    // The file of this run stays even when it alone is past every limit, and even when it is the oldest.
    const none = { keepDays: 0, keepFiles: 0, keepBytes: 0, tempMaxAgeMs: 0 }
    expect(await cleanDiagnosticDir(target, new Date(now.getTime() + 86_400_000), names[9], none)).toEqual({ removed: 9, kept: 1, failed: 0 })
    expect(exportsIn(target.dir)).toEqual([names[9]])
    expect(readdirSync(target.dir).sort()).toEqual([DIAGNOSTIC_ALIAS_KEY_FILE, names[9]].sort())
    // A directory that is gone is a failed clean-up, not an error.
    expect(await cleanDiagnosticDir({ dir: join(root, 'gone'), uid: target.uid }, now)).toEqual({ removed: 0, kept: 0, failed: 1 })
  })

  it('runs at the end of every run with the flag, dirty or clean', async () => {
    const dir = freshDir()
    const target = await prepareDiagnosticDir(dir) as DiagnosticDir
    const old = [daysAgo(20), daysAgo(21)]
    for (const name of old) writeFileSync(join(target.dir, name), '{}', { mode: 0o600 })
    writeFileSync(join(target.dir, daysAgo(2)), '{}', { mode: 0o600 })

    const clean = await openCompareDiagnostic(dir, META)
    await compare(cleanScenario(), { diagnostic: clean })
    writeFileSync(join(target.dir, old[0]), '{}', { mode: 0o600 })
    expect(JSON.parse(await clean.finish({ complete: true, exitCode: 0, mismatch: null, release: FIXTURE_RELEASE_ID }, now)))
      .toEqual({ diagnostic_export: 'none', deltas: 0, removed: 2, kept: 1 })

    for (const name of old) writeFileSync(join(target.dir, name), '{}', { mode: 0o600 })
    const dirty = await openCompareDiagnostic(dir, META)
    await compare(mismatchScenario().scenario, { diagnostic: dirty })
    const last = JSON.parse(await dirty.finish(DIRTY, now)) as { file: string }
    expect(last).toMatchObject({ diagnostic_export: 'written', removed: 2, kept: 2 })
    expect(exportsIn(dir)).toEqual([daysAgo(2), last.file].sort())
    // The key outlives the exports: the aliases of the next export are the same.
    expect(aliasKeyOf(dir)).toEqual(target.key)
  })
})

// The real entry point, under Deno, over the same synthetic database.
const denoAvailable = spawnSync('deno', ['--version'], { stdio: 'ignore' }).status === 0
// Where CI promises Deno (the `functions` job), its absence fails instead of skipping.
it.runIf(process.env.REQUIRE_DENO === '1')('has Deno where the job says it must', () => {
  expect(denoAvailable).toBe(true)
})

describe.skipIf(!denoAvailable)('standings-compare.ts under Deno, with and without --diagnostic-dir', () => {
  const repo = process.cwd()
  const SECRET_URL = 'postgres://postgres.fixture:SEGREDO-FIXTURE@127.0.0.1:1/postgres'
  let runs = 0

  function run(scenario: FakeScenario, args: string[], options: { umask?: string } = {}) {
    const cwd = join(root, `deno-run-${++runs}`)
    mkdirSync(cwd)
    writeFileSync(join(cwd, 'scenario.json'), JSON.stringify(scenario))
    writeFileSync(join(cwd, 'writes.jsonl'), '')
    const deno = [
      'run', '--no-lock', '--no-remote', '--import-map', join(repo, 'tests/deno/standings-compare-import-map.json'),
      '--allow-env', '--allow-read', '--allow-write', join(repo, 'scripts/mp-refactor/standings-compare.ts'), ...args,
    ]
    const result = spawnSync('sh', ['-c', `umask ${options.umask ?? '022'}; exec deno "$@"`, 'sh', ...deno], {
      // A fixed limit, not spawnTimeoutMs(): each test runs two or more of these children before its first
      // assertion and spawnSync does not throw on a timeout, so a share of the test's timeout per child would
      // let a hung Deno hold the test for several times its timeout. This file runs only in CI's `functions`
      // job (15 min) and not in the private-suite gate, where 2 x 120 s fails with both children's stderr.
      cwd, encoding: 'utf8', timeout: 120_000,
      env: { ...process.env, NO_COLOR: '1', MP_SETTLEMENT_DB_URL: SECRET_URL, FAKE_PG_SCENARIO: join(cwd, 'scenario.json'), FAKE_PG_WRITES: join(cwd, 'writes.jsonl') },
    })
    const idsFile = join(cwd, `standings-compare-mismatch-${FIXTURE_MISMATCH_ID}.txt`)
    return {
      cwd,
      status: result.status,
      stdout: result.stdout.split('\n').filter(Boolean),
      stderr: result.stderr,
      writes: readFileSync(join(cwd, 'writes.jsonl'), 'utf8'),
      ids: existsSync(idsFile) ? readFileSync(idsFile, 'utf8') : null,
    }
  }

  it('a dirty night: same exit code, same mismatch row and same list of ids; the lines change, and the ids file moves into the directory', () => {
    const { scenario, expected, userIds } = mismatchScenario()
    const dir = freshDir()
    const plain = run(scenario, [])
    const flagged = run(scenario, ['--diagnostic-dir', dir], { umask: '000' })
    expect([plain.status, flagged.status], plain.stderr + flagged.stderr).toEqual([1, 1])
    expect(flagged.writes).toBe(plain.writes)
    const writes = flagged.writes.trim().split('\n').map((line) => JSON.parse(line) as FakeWrite)
    expect(writes).toHaveLength(1)
    expect(writes[0].query).toContain('insert into public.multiplayer_standings_compare_mismatches')
    expect(JSON.parse(String(writes[0].params[4]))).toEqual(userIds)
    // The ids file: the same list, in the working directory without the flag, and with it in the
    // private directory, which outlives the working directory of the nightly run.
    expect(plain.ids).toBe(`${userIds.join('\n')}\n`)
    expect(readFileSync(join(dir, IDS_FILE), 'utf8')).toBe(plain.ids)
    expect(flagged.ids).toBeNull()
    expect(readdirSync(flagged.cwd).sort()).toEqual(['scenario.json', 'writes.jsonl'])

    // Without the flag: the lines of always, of which the cron log keeps one or two differences
    // per window, and they name nobody. The line of the mismatch points at the file, with no id.
    const summaryLine = JSON.stringify({ windows: WINDOWS, differing: DIFFERING_WINDOWS, explained_users: 0 })
    expect(plain.stdout).toContain(summaryLine)
    const recovered = plain.stdout.map(cronLine).flatMap((line) => line.match(LEGACY_DIFF) ?? [])
    expect(recovered).toHaveLength(18)
    expect(plain.stdout).toHaveLength(WINDOWS + 2)
    expect(plain.stdout[plain.stdout.length - 1]).toBe(JSON.stringify({ mismatch: FIXTURE_MISMATCH_ID, differing_users: userIds.length, differing_user_ids_file: IDS_FILE }))
    expectNoLeak(plain.stdout.join('\n'), 'stdout without the flag')
    expect(plain.stdout.join('\n')).not.toContain(plain.cwd)
    expect(plain.stderr.trim()).toBe('A room caught mid-settlement differs until the sweeper applies its standings: run again within 24 hours '
      + `with --explained-users-file ${IDS_FILE} and a --note. The terminal shows no user id, and a release that leaves one of the 28 out does not explain the mismatch.`)

    // With it: counts, the same summary line, and nothing a log should not hold.
    expect(flagged.stdout).toContain(summaryLine)
    expect(flagged.stdout).toContain(JSON.stringify({
      mismatch: FIXTURE_MISMATCH_ID, differing_users: userIds.length, differing_user_ids_file_written: true, differing_user_ids_file_in: 'diagnostic-dir',
    }))
    expect(flagged.stderr.trim()).toBe(AGGREGATE_MISMATCH_HINT)
    for (const line of [...flagged.stdout, ...flagged.stderr.split('\n')]) {
      expect(line.length, line).toBeLessThanOrEqual(CRON_LINE_MAX)
    }
    for (const line of flagged.stdout) expect(() => JSON.parse(line)).not.toThrow()
    expectNoLeak([...flagged.stdout, flagged.stderr].join('\n'), 'terminal')
    expect([...flagged.stdout, flagged.stderr].join('\n')).not.toContain(flagged.cwd)

    // The export: all the deltas, the mismatch row it belongs to, private even under umask 000.
    const last = JSON.parse(flagged.stdout[flagged.stdout.length - 1]) as { diagnostic_export: string; file: string; deltas: number; sha256: string }
    expect(last).toMatchObject({ diagnostic_export: 'written', deltas: DELTAS, windows: DIFFERING_WINDOWS, removed: 0, kept: 1 })
    const text = readFileSync(join(dir, last.file), 'utf8')
    expect(createHash('sha256').update(text).digest('hex')).toBe(last.sha256)
    expect([mode(dir), mode(join(dir, last.file)), mode(join(dir, DIAGNOSTIC_ALIAS_KEY_FILE)), mode(join(dir, IDS_FILE))]).toEqual([0o700, 0o600, 0o600, 0o600])
    expect(readdirSync(dir).sort()).toEqual([DIAGNOSTIC_ALIAS_KEY_FILE, last.file, IDS_FILE].sort())
    const document = JSON.parse(text) as DiagnosticExport
    expect(sorted(document.deltas)).toEqual(sorted(exportedDeltas(expected, document, aliasKeyOf(dir))))
    expect(document.outcome).toEqual({ complete: true, exit_code: 1, mismatch: FIXTURE_MISMATCH_ID, release: null })
    expect(Math.abs(Date.parse(document.generated_at) - Date.now())).toBeLessThan(10 * 60_000)
    for (const [path, hash] of Object.entries(document.sources)) expect(hash, path).toBe(createHash('sha256').update(readFileSync(path)).digest('hex'))
    expectNoLeak(text, 'export')
  }, 240_000)

  it('explained and clean nights: same exit code and same release row', () => {
    const { scenario, userIds } = mismatchScenario()
    const ids = join(root, 'explained-ids.txt')
    writeFileSync(ids, `${userIds.join('\n')}\n`)
    const explain = ['--explained-users-file', ids, '--note', 'synthetic: accounts deleted after the settlement']
    const dir = freshDir()
    const plain = run(scenario, explain)
    const flagged = run(scenario, [...explain, '--diagnostic-dir', dir])
    expect([plain.status, flagged.status], plain.stderr + flagged.stderr).toEqual([0, 0])
    expect(flagged.writes).toBe(plain.writes)
    expect(flagged.writes).toContain('insert into public.multiplayer_standings_read_gate')
    expect(flagged.writes).not.toContain('multiplayer_standings_compare_mismatches')
    const release = JSON.stringify({ release: FIXTURE_RELEASE_ID, explained_users: userIds.length })
    expect([plain.stdout.includes(release), flagged.stdout.includes(release), flagged.stderr]).toEqual([true, true, ''])
    expectNoLeak(flagged.stdout.join('\n'), 'terminal')
    expectNoLeak(plain.stdout.join('\n'), 'stdout without the flag')
    expect([plain.ids, flagged.ids, existsSync(join(dir, IDS_FILE))]).toEqual([null, null, false])
    const document = readExport(dir, exportsIn(dir)[0])
    expect(document.outcome).toEqual({ complete: true, exit_code: 0, mismatch: null, release: FIXTURE_RELEASE_ID })
    expect(document.summary).toMatchObject({ deltas: 0, explained_deltas: DELTAS })

    const cleanDir = freshDir()
    const cleanPlain = run(cleanScenario(), [])
    const cleanFlagged = run(cleanScenario(), ['--diagnostic-dir', cleanDir])
    expect([cleanPlain.status, cleanFlagged.status], cleanPlain.stderr + cleanFlagged.stderr).toEqual([0, 0])
    expect(cleanFlagged.writes).toBe(cleanPlain.writes)
    expect(cleanFlagged.writes).toContain('insert into public.multiplayer_standings_read_gate')
    expect(cleanFlagged.stdout[cleanFlagged.stdout.length - 1]).toBe(JSON.stringify({ diagnostic_export: 'none', deltas: 0, removed: 0, kept: 0 }))
    expect(readdirSync(cleanDir)).toEqual([DIAGNOSTIC_ALIAS_KEY_FILE])
    expect([cleanPlain.ids, cleanFlagged.ids]).toEqual([null, null])
  }, 240_000)

  it('usage errors and a refused directory: exit codes and rows as without the flag', () => {
    const { scenario } = mismatchScenario()
    // A pointless explanation is 64 and writes nothing, with or without the flag.
    const pointless = ['--explained-users', fixtureUserId(99), '--note', 'nobody']
    const dir = freshDir()
    const plain = run(cleanScenario(), pointless)
    const flagged = run(cleanScenario(), [...pointless, '--diagnostic-dir', dir])
    expect([plain.status, flagged.status, plain.writes, flagged.writes]).toEqual([64, 64, '', ''])
    expect(flagged.stderr).toBe(plain.stderr)
    expect(exportsIn(dir)).toEqual([])
    // A bad flag is refused before the compare, as before.
    const bad = run(scenario, ['--seasons', '1', '--diagnostic-dir', dir])
    expect([bad.status, bad.stdout, bad.writes]).toEqual([64, [], ''])

    // A directory inside this checkout, or no directory at all: the night still counts.
    const reference = run(scenario, [])
    for (const [args, reason] of [
      [['--diagnostic-dir', IN_REPO], 'inside-git'],
      [['--diagnostic-dir', 'relative/dir'], 'not-absolute'],
      [['--diagnostic-dir'], 'not-absolute'],
    ] as Array<[string[], string]>) {
      const refused = run(scenario, args)
      expect(refused.status, refused.stderr).toBe(1)
      expect(refused.writes).toBe(reference.writes)
      // The ids file is where it goes without the flag, and the line says so.
      expect(refused.ids).toBe(reference.ids)
      expect(refused.stdout).toContain(JSON.stringify({
        mismatch: FIXTURE_MISMATCH_ID, differing_users: 28, differing_user_ids_file_written: true, differing_user_ids_file_in: 'working-directory',
      }))
      expect(refused.stdout[refused.stdout.length - 1]).toBe(JSON.stringify({ diagnostic_export: 'refused', reason, deltas: DELTAS }))
      expectNoLeak([...refused.stdout, refused.stderr].join('\n'), 'terminal')
      expect(existsSync(join(refused.cwd, 'relative'))).toBe(false)
    }
    expect(existsSync(IN_REPO)).toBe(false)
  }, 240_000)

  it('an ids file that cannot be written and a compare that dies: as without the flag, and the export is kept', () => {
    const { scenario, userIds } = mismatchScenario()
    // The warning names the row, not the path nor the system's message.
    const unwritable = ['--mismatch-ids-file', '/nonexistent-standings-dir/ids.txt']
    const dir = freshDir()
    const plain = run(scenario, unwritable)
    const flagged = run(scenario, [...unwritable, '--diagnostic-dir', dir])
    expect([plain.status, flagged.status], plain.stderr + flagged.stderr).toEqual([1, 1])
    expect(flagged.writes).toBe(plain.writes)
    expect(plain.stderr).toContain('/nonexistent-standings-dir/ids.txt')
    expect(flagged.stderr.trim().split('\n')).toEqual([aggregateIdsFileWarning(FIXTURE_MISMATCH_ID), AGGREGATE_MISMATCH_HINT])
    expect(flagged.stdout).toContain(JSON.stringify({
      mismatch: FIXTURE_MISMATCH_ID, differing_users: userIds.length, differing_user_ids_file_written: false, differing_user_ids_file_in: null,
    }))
    expect(readExport(dir, exportsIn(dir)[0]).deltas).toHaveLength(DELTAS)
    expect(existsSync(join(dir, IDS_FILE))).toBe(false)

    // --mismatch-ids-file still places the file, with the flag too: there, and not in the directory.
    const chosen = join(root, 'chosen-ids.txt')
    const chosenDir = freshDir()
    const placed = run(scenario, ['--mismatch-ids-file', chosen, '--diagnostic-dir', chosenDir])
    expect([placed.status, placed.writes, placed.ids]).toEqual([1, plain.writes, null])
    expect(readFileSync(chosen, 'utf8')).toBe(`${userIds.join('\n')}\n`)
    expect(placed.stdout).toContain(JSON.stringify({
      mismatch: FIXTURE_MISMATCH_ID, differing_users: userIds.length, differing_user_ids_file_written: true, differing_user_ids_file_in: 'mismatch-ids-file',
    }))
    expect(existsSync(join(chosenDir, IDS_FILE))).toBe(false)
    expectNoLeak([...placed.stdout, placed.stderr].join('\n'), 'terminal')

    // The directory cannot take the ids file (its name is a directory there): the same warning,
    // the same exit code and row, and the export is written all the same.
    const takenDir = freshDir()
    mkdirSync(join(takenDir, IDS_FILE), { recursive: true, mode: 0o700 })
    chmodSync(takenDir, 0o700)
    const taken = run(scenario, ['--diagnostic-dir', takenDir])
    expect([taken.status, taken.writes, taken.ids]).toEqual([1, plain.writes, null])
    expect(taken.stderr.trim().split('\n')).toEqual([aggregateIdsFileWarning(FIXTURE_MISMATCH_ID), AGGREGATE_MISMATCH_HINT])
    expect(taken.stdout).toContain(JSON.stringify({
      mismatch: FIXTURE_MISMATCH_ID, differing_users: userIds.length, differing_user_ids_file_written: false, differing_user_ids_file_in: null,
    }))
    expect(JSON.parse(taken.stdout[taken.stdout.length - 1])).toMatchObject({ diagnostic_export: 'written', deltas: DELTAS })
    expect(readdirSync(takenDir).sort()).toEqual([DIAGNOSTIC_ALIAS_KEY_FILE, exportsIn(takenDir)[0], IDS_FILE].sort())
    expect(readdirSync(join(takenDir, IDS_FILE))).toEqual([])
    expectNoLeak([...taken.stdout, taken.stderr].join('\n'), 'terminal')

    // The last competition cannot be read: the run ends in an error, after 14 of its 15 windows.
    const broken = { rules: scenario.rules.filter((rule) => rule.param?.[1] !== 'worldcup') }
    const deadDir = freshDir()
    const dead = run(broken, [])
    const deadFlagged = run(broken, ['--diagnostic-dir', deadDir])
    expect(dead.stderr).toContain('fake-postgres: no rule')
    expect(dead.status).not.toBe(0)
    expect([deadFlagged.status, deadFlagged.writes]).toEqual([dead.status, dead.writes])
    expect(deadFlagged.writes).toBe('')
    const last = JSON.parse(deadFlagged.stdout[deadFlagged.stdout.length - 1]) as { diagnostic_export: string; deltas: number; file: string }
    expect(last).toMatchObject({ diagnostic_export: 'written', deltas: DELTAS - 7 })
    const document = readExport(deadDir, last.file)
    expect(document.outcome).toEqual({ complete: false, exit_code: null, mismatch: null, release: null })
    expect(document.windows).toHaveLength(WINDOWS - 1)
    expectNoLeak(deadFlagged.stdout.join('\n'), 'terminal')
  }, 240_000)

  it('after the read switch (0244), refuses to compare the RPCs with themselves unless --load-legacy', () => {
    const { scenario } = mismatchScenario()
    const switched = {
      rules: scenario.rules.map((rule) => (rule.includes.startsWith("to_regprocedure('public.multiplayer_season_standings_rows(")
        ? { ...rule, rows: [{ applied: true }] }
        : rule)),
    }
    const dir = freshDir()
    const plain = run(switched, [])
    const flagged = run(switched, ['--diagnostic-dir', dir])
    // 64 and no row: a release over reads that already come from the standings proves nothing.
    expect([plain.status, flagged.status, plain.writes, flagged.writes, plain.ids]).toEqual([64, 64, '', '', null])
    expect(plain.stderr.trim()).toBe('The read switch (0244) is applied: pass --load-legacy.')
    expect(plain.stdout).toEqual([])
    expect(flagged.stderr.trim()).toBe(plain.stderr.trim())
    expect(JSON.parse(flagged.stdout[flagged.stdout.length - 1])).toMatchObject({ diagnostic_export: 'none', deltas: 0 })
    expect(exportsIn(dir)).toEqual([])
  }, 240_000)
})

describe('the fixture of these tests', () => {
  it('is synthetic and has the shape the tests count on', async () => {
    const { expected, userIds, scenario } = mismatchScenario()
    expect(userIds).toHaveLength(28)
    expect(userIds.every((id) => /^11111111-1111-4111-8111-0000000000\d\d$/.test(id))).toBe(true)
    const season = expected.filter((delta) => delta.window === 'season').length
    const weekend = expected.filter((delta) => delta.window === 'weekend').length
    const competitions = FIXTURE_COMPETITIONS.reduce((sum, [, pairs]) => sum + pairs, 0)
    expect([season, weekend, competitions, 2 * season + weekend + competitions]).toEqual([31, 3, 30, DELTAS])
    expect(expected.filter((delta) => delta.window.startsWith('competition:'))).toHaveLength(competitions)
    // A query the compare does not make today has no answer here: a new read would fail the tests.
    await expect(fakeSql(scenario, []).unsafe('select 1')).rejects.toThrow(/fake-postgres: no rule/)
  })
})
