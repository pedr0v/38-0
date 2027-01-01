import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { collect, envelope } from '../scripts/ci-metrics.mjs'
import { cleanRow, summarize } from '../scripts/ci-metrics-summary.mjs'
import { functionLines, mutationRows } from '../scripts/mutation.mjs'

// The metrics of the mutation job, from a report of StrykerJS: where each mutant is and what became
// of it, never its code.

type Row = Record<string, unknown>
type Mutant = { mutant_id: string; line: number; operator: string; status: string }
const text = [
  'const before = 1',
  'export function decideTwoLegScores(a: number, b: number) {',
  '  return a > b ? a > b : before',
  '}',
  '/** A comment. */',
  'export function runShootoutWithXI() {',
  '  return before',
  '}',
].join('\n')
const at = (line: number, column: number, length: number) => ({ start: { line, column }, end: { line, column: column + length } })
const mutant = (status: string, more: Row = {}) => ({ id: '1', mutatorName: 'EqualityOperator', replacement: 'a >= b', status, location: at(3, 10, 5), ...more })
const report = (first = 'Killed') => [
  mutant('Survived', { location: at(3, 18, 5) }), mutant(first), mutant('Timeout', { replacement: 'true' }), mutant('NoCoverage', { replacement: 'false' }),
  mutant('RuntimeError', { mutatorName: 'BlockStatement', replacement: '{}', location: at(7, 3, 13) }),
]
const rowsOf = (mutants = report(), source = text, equivalents: Array<{ id: string; reason: string }> = []) => mutationRows({ mutants, text: source, equivalents })
const mutantsOf = (rows: Row[]) => rows[0].mutants as Mutant[]

describe('the mutation metrics', () => {
  it('finds the lines of a function by its name, and refuses one that is gone', () => {
    expect(functionLines(text, ['runShootoutWithXI', 'decideTwoLegScores'])).toEqual([
      { name: 'runShootoutWithXI', start: 6, end: 8 }, { name: 'decideTwoLegScores', start: 2, end: 4 },
    ])
    expect(() => functionLines(text, ['before'])).toThrow('no function before')
  })

  it('counts each outcome apart, and scores the killed over the ones a test could notice', () => {
    const [twoLegs, shootout]: Row[] = rowsOf()
    expect(twoLegs).toMatchObject({ function: 'decideTwoLegScores', generated: 4, denominator: 4, killed: 1, survived: 1, timeout: 1, no_coverage: 1, equivalent: 0, invalid: 0, score: 0.25 })
    expect(twoLegs.survivors).toEqual([{ mutant_id: expect.stringMatching(/^[0-9a-f]{16}$/), file: 'src/engine/season.ts', line: 3, operator: 'EqualityOperator', status: 'survived' }])
    expect(shootout).toMatchObject({ function: 'runShootoutWithXI', generated: 1, invalid: 1, score: 0 })

    const { mutant_id: id } = (twoLegs.survivors as Mutant[])[0]
    expect(rowsOf(report(), text, [{ id, reason: 'none' }])[0]).toMatchObject({ generated: 4, denominator: 3, survived: 0, survivors: [], equivalent: 1, score: 1 / 3 })
    // The list only explains a survivor: it never hides that a test killed the mutant.
    const [first] = mutantsOf(rowsOf())
    expect(rowsOf(report(), text, [{ id: first.mutant_id, reason: 'none' }])[0]).toMatchObject({ killed: 1, equivalent: 0 })
  })

  it('keeps the id of a mutant when the code around the function moves, and tells equal ones apart', () => {
    const ids = mutantsOf(rowsOf()).map((row) => row.mutant_id)
    expect(new Set(ids).size).toBe(4)
    const moved = report().map((row) => ({ ...row, location: { start: { ...row.location.start, line: row.location.start.line + 2 }, end: { ...row.location.end, line: row.location.end.line + 2 } } }))
    const rows = mutantsOf(rowsOf(moved, `// one\n// two\n${text}`))
    expect(rows.map((row) => row.mutant_id)).toEqual(ids)
    expect(rows[0].line).toBe(5)
  })

  it('reaches the artifact whole, and a line with anything else in a mutant does not', () => {
    const env = { GITHUB_JOB: 'mutation', GITHUB_REPOSITORY: 'pedr0v/38-0', GITHUB_SHA: 'b'.repeat(40), GITHUB_RUN_ID: '77', GITHUB_RUN_ATTEMPT: '1', GITHUB_EVENT_NAME: 'workflow_dispatch' }
    const context = envelope(env)
    const collected: Row[] = collect({ job: 'mutation', status: 'success', steps: {}, raw: (name: string) => (name === 'mutation' ? rowsOf() : null), cwd: '/work' })
    const lines = collected.filter((row) => row.kind === 'mutation').map((row) => ({ ...context, ...row }))
    expect(lines).toHaveLength(2)
    expect(JSON.stringify(lines)).not.toContain('a >= b')
    const cleaned = lines.map((row) => cleanRow(row, context))
    expect(cleaned).toMatchObject(rowsOf())
    expect(summarize(cleaned as Row[], 0)).toMatchObject({ mutation: { decideTwoLegScores: { score: 0.25, survived: 1 }, runShootoutWithXI: { score: 0, survived: 0 } } })

    const [line] = lines as unknown as Array<{ mutants: Mutant[] }>
    const [first] = line.mutants
    for (const bad of [{ mutants: [{ ...first, replacement: 'a >= b' }] }, { mutants: [{ ...first, operator: 'a >= b' }] }, { mutants: [null] }, { mutants: {} }, { score: 2 }, { sample: { seed: 1 } }, { scope: ['../x'] }]) {
      expect(cleanRow({ ...line, ...bad }, context), JSON.stringify(bad)).toBeNull()
    }
  })

  it('has a reason for each mutant left out of the score', () => {
    const listed: Array<{ id: string; reason: string }> = JSON.parse(readFileSync(resolve(import.meta.dirname, '../scripts/mutation-equivalents.json'), 'utf8'))
    expect(new Set(listed.map((entry) => entry.id)).size).toBe(listed.length)
    for (const { id, reason } of listed) {
      expect(id).toMatch(/^[0-9a-f]{16}$/)
      expect(reason.length, id).toBeGreaterThan(20)
    }
  })
})
