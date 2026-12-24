// The title of the draft album wraps on long names and duels. Its font draws an accented capital
// above the em box, so at line-height 1 the accent runs into the line above. Tests have no layout:
// this reads the rules at each breakpoint, and the pixels of every title are measured in the PR.
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { declared, parseRules } from './css-rules'

/** The ink of Anton, in em from the baseline (public/fonts/anton-latin.woff2). */
const ACCENTED_CAPITAL = 1.101 // É, Á, Ó
const CEDILLA = 0.308 // Ç, below the baseline
const DIGIT = 0.87 // the year is the tallest thing a title puts right under a Ç

const title = parseRules(readFileSync(resolve(__dirname, '../src/components/DraftAlbum.css'), 'utf8'))
  .filter((rule) => rule.selector === '.draft-screen .album-header h2')
const wide = declared(title.find((rule) => rule.media === null)!)
const phone = { ...wide, ...declared(title.find((rule) => rule.media === '@media (max-width: 640px)')!) }

describe('the title of the draft album', () => {
  it.each([['wide', wide], ['phone', phone]])('keeps the ink of two lines apart (%s)', (_, style) => {
    const size = parseFloat(style['font-size'])
    const line = parseFloat(style['line-height'])
    expect(style['line-height']).toMatch(/px$/)
    expect(line).toBeGreaterThan(ACCENTED_CAPITAL * size + 1)
    expect(line).toBeGreaterThan((CEDILLA + DIGIT) * size)
  })

  it.each([['wide', wide], ['phone', phone]])('takes no more room than its font on one line (%s)', (_, style) => {
    const [block, inline] = style.margin.split(' ').map(parseFloat)
    expect(inline).toBe(0)
    expect(parseFloat(style['line-height']) + 2 * block).toBe(parseFloat(style['font-size']))
  })
})
