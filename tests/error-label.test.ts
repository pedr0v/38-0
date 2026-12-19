import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { NOT_AN_ERROR, errorMessage, errorName } from '../supabase/functions/_shared/errorLabel'

const root = resolve(__dirname, '..')
const HELPER = 'supabase/functions/_shared/errorLabel.ts'

describe('the label of a thrown value that is not an Error', () => {
  it('gives the name or the message of an Error, and one label for anything else', () => {
    const error = Object.assign(new Error('row 42 not found'), { name: 'PostgrestError' })
    expect(errorName(error)).toBe('PostgrestError')
    expect(errorMessage(error)).toBe('row 42 not found')
    for (const thrown of ['text', 42, null, undefined, { message: 'not an Error' }]) {
      expect(errorName(thrown)).toBe(NOT_AN_ERROR)
      expect(errorMessage(thrown)).toBe(NOT_AN_ERROR)
    }
  })

  it('is written in one place: no runtime folder spells a label of its own', () => {
    const files = execFileSync('git', ['-c', 'core.quotePath=false', 'ls-files', '-z', 'src', 'supabase/functions', 'workers', 'functions'], { cwd: root, encoding: 'utf8' })
      .split('\0')
      .filter((path) => /\.(ts|tsx|mjs)$/.test(path) && path !== HELPER && !path.includes('engineBundle'))
    expect(files.length).toBeGreaterThan(100)
    const inline = /instanceof Error \? \w+\.(name|message)[^:]*: '(unknown|unknown-error)'|'unknown-error'/
    const found = files.filter((path) => inline.test(readFileSync(resolve(root, path), 'utf8')))
    expect(found, `use errorName, errorMessage or NOT_AN_ERROR from ${HELPER}`).toEqual([])
  })
})
