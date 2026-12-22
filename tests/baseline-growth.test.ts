import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { GROWTH_FILE, GROWTH_LISTS, GrowthError, checkDeclared, growthDeclarations, newDeclarations } from '../scripts/baseline-growth.mjs'
import { CYCLES_FILE, KNIP_SUPPRESSIONS } from '../scripts/dead-code.mjs'

// Both scripts/dead-code.mjs and scripts/lint-baseline.mjs read baseline-growth.json: their own
// tests cover the check of each frozen list.
const text = (...growth: unknown[]) => JSON.stringify({ version: 1, growth })
const entry = { list: KNIP_SUPPRESSIONS, added: 2, reason: 'new entry file' }

describe('baseline-growth.json', () => {
  it('is valid in this repository and knows every frozen list', () => {
    expect(() => growthDeclarations(readFileSync(resolve(import.meta.dirname, '..', GROWTH_FILE), 'utf8'))).not.toThrow()
    expect(GROWTH_LISTS).toEqual([KNIP_SUPPRESSIONS, CYCLES_FILE, 'eslint-suppressions.json'])
  })

  it('reads a missing file as no declaration', () => {
    expect(growthDeclarations(null)).toEqual([])
  })

  it('rejects a declaration without a known list, a number or a reason', () => {
    const invalid = [
      '{', '{}', text(null), text({ ...entry, list: 'knip.json' }), text({ ...entry, added: 0 }), text({ ...entry, added: '2' }),
      text({ ...entry, reason: '' }), text({ ...entry, reason: '  ' }), text({ list: entry.list, added: 2 }),
    ]
    for (const value of invalid) expect(() => growthDeclarations(value), value).toThrow(GrowthError)
  })

  it('counts only what the base does not declare, also when the same declaration repeats', () => {
    expect(newDeclarations(null, text(entry))).toEqual([entry])
    expect(newDeclarations(text(entry), text(entry))).toEqual([])
    expect(newDeclarations(text(entry), text(entry, entry))).toEqual([entry])
    expect(newDeclarations(text(entry), text())).toEqual([])
  })

  it('needs the same number as the growth, and no declaration without growth', () => {
    expect(checkDeclared({ [KNIP_SUPPRESSIONS]: 2 }, [entry]).failed).toBe(false)
    expect(checkDeclared({ [KNIP_SUPPRESSIONS]: 3 }, [entry]).failed).toBe(true)
    expect(checkDeclared({ [KNIP_SUPPRESSIONS]: 0 }, []).lines).toEqual([])
    const stale = checkDeclared({ [KNIP_SUPPRESSIONS]: 0 }, [entry])
    expect(stale.failed).toBe(true)
    expect(stale.lines.join('\n')).toContain(`take the new declaration out of ${GROWTH_FILE}`)
  })
})
