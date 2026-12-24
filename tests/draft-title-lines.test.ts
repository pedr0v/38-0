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

const ASCENT = 1.176 // the line box of Anton, which centers the em box on the line
const DESCENT = 0.329

const rules = parseRules(readFileSync(resolve(__dirname, '../src/components/DraftAlbum.css'), 'utf8'))
const read = (selector: string, media: string | null) => declared(rules.find((rule) => rule.selector === selector && rule.media === media)!)
const PHONE = '@media (max-width: 640px)'
const wide = read('.draft-screen .album-header h2', null)
const phone = { ...wide, ...read('.draft-screen .album-header h2', PHONE) }
const wideGap = parseFloat(read('.draft-screen .album-title', null).gap)
const phoneGap = parseFloat(read('.draft-screen .album-title', PHONE)['row-gap'])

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

  it.each([['wide', wide, wideGap], ['phone', phone, phoneGap]] as const)('keeps a cedilla clear of the stamp under it (%s)', (_, style, gap) => {
    const size = parseFloat(style['font-size'])
    const baselineToStamp = parseFloat(style['line-height']) / 2 - ((ASCENT - DESCENT) / 2) * size + parseFloat(style.margin) + gap
    expect(baselineToStamp).toBeGreaterThan(CEDILLA * size + 3)
  })
})
