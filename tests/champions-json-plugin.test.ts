import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

import { SQUADS } from '../src/data/squadsData.champions'
import { parseGeneratedChampionsPool } from '../vite.squad-language-pools'
import { championsPoolAsJson } from '../vitest.champions-json'

// The test runs read src/data/squadsData.champions.ts as one JSON string (vitest.champions-json.ts),
// because the syntax tree of its 69,000-line array literal cost the Vitest main process 330 MB.
// These tests keep that shortcut honest: same squads as the file, and only that file.

const ROOT = resolve(__dirname, '..')
const MODULE = resolve(ROOT, 'src/data/squadsData.champions.ts')

type Transform = (code: string, id: string) => { code: string } | null
const transform = (championsPoolAsJson() as unknown as { transform: Transform }).transform

function evaluate(result: { code: string } | null): unknown {
  expect(result?.code).toMatch(/^export const SQUADS = JSON\.parse\("/)
  return new Function(result!.code.replace('export const SQUADS =', 'return'))()
}

describe('the Champions pool of the test runs', () => {
  it('is on in the Vitest config', () => {
    expect(readFileSync(resolve(ROOT, 'vitest.config.ts'), 'utf8')).toContain('championsPoolAsJson()')
  })

  it('holds every squad of the generated module, field for field', () => {
    const source = readFileSync(MODULE, 'utf8')
    // The ids as the file prints them, read without the parser the plugin uses.
    const printedIds = [...source.matchAll(/^ {4}"id": "([^"\n]+)",?\r?$/gm)].map((match) => match[1])
    expect(printedIds.length).toBeGreaterThan(200)
    expect(SQUADS.map((squad) => squad.id)).toEqual(printedIds)
    expect(SQUADS).toEqual(parseGeneratedChampionsPool(source, MODULE))
    // What the plugin serves for the real file, evaluated here.
    expect(evaluate(transform(source, MODULE))).toEqual(SQUADS)
  })

  it('serves the module as JSON with or without a query, and no other module', () => {
    const source = [
      '// Generated.',
      "import type { Squad } from './types'",
      '',
      'export const SQUADS: Squad[] = [',
      '  { "id": "1956-a", "title": { "pt": "Aspas \\"duplas\\" e \\\\ barra", "en": "It\'s `x` ${y}" }, "players": [] }',
      ']',
      '',
    ].join('\n')
    const squads = [{ id: '1956-a', title: { pt: 'Aspas "duplas" e \\ barra', en: "It's `x` ${y}" }, players: [] }]

    expect(evaluate(transform(source, '/repo/src/data/squadsData.champions.ts'))).toEqual(squads)
    expect(evaluate(transform(source, '/repo/src/data/squadsData.champions.ts?squad-lang=pt'))).toEqual(squads)
    expect(transform(source, '/repo/src/data/squadsData.english.ts')).toBeNull()
    expect(transform(source, '/repo/src/data/squadsData.champions.v7.ts')).toBeNull()
    expect(transform(source, '/repo/src/data/v7/squadsData.champions.ts')).toBeNull()
  })

  it('fails loudly when the module stops being one JSON array', () => {
    expect(() => transform('export const OTHER = 1\n', MODULE)).toThrow(/Could not find the generated SQUADS array/)
    expect(() => transform('export const SQUADS: Squad[] = [{ id: 1 }]\nexport const MORE = 2\n', MODULE)).toThrow(SyntaxError)
  })
})
