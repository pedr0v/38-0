// The subscription's legal links (Terms of Use / Privacy Policy) sit in the account drawer, on the
// plans page (member and Patron) and in the member offer. src/index.css sets no colour for `a`, so
// a link rule without one falls back to the browser's link blue (#0000ee): 1.8:1 on the dark sheets
// and on the Patron card, which is dark in both themes. The links take the disclosure's text colour,
// visited ones too, and keep their size and underline.
import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { declared, parseRules, selectorsOf } from './css-rules'

const root = resolve(__dirname, '..')
const read = (path: string) => readFileSync(join(root, path), 'utf8')
const RULES = parseRules(read('src/components/SubscriptionDisclosure.css')).filter((rule) => !rule.keyframes)
const INDEX = parseRules(read('src/index.css'))

/** The last colour a top-level rule of the disclosure sheet gives to this selector. */
const colourOf = (selector: string) => RULES
  .filter((rule) => !rule.media && selectorsOf(rule.selector).includes(selector))
  .map((rule) => declared(rule).color)
  .filter(Boolean)
  .at(-1)

describe('subscription legal links', () => {
  it('relies on the disclosure sheet for the colour: index.css colours no bare link', () => {
    // If index.css ever colours every link, this test should move there.
    const bare = INDEX.filter((rule) => selectorsOf(rule.selector).some((selector) => /^a(:[\w-]+)?$/.test(selector)))
    expect(bare.map((rule) => declared(rule).color).filter(Boolean)).toEqual([])
  })

  it('gives links and visited links the text colour of the disclosure', () => {
    expect(colourOf('.subscription-disclosure a')).toBe('inherit')
    expect(colourOf('.subscription-disclosure a:visited')).toBe('inherit')
  })

  it('keeps the 44px target and the underline', () => {
    const link = RULES.find((rule) => selectorsOf(rule.selector).includes('.subscription-disclosure a'))!
    expect(declared(link)['min-height']).toBe('44px')
    expect(declared(link)['text-decoration']).toBe('underline')
    // The keyboard ring comes from the shared focus rules, not from this sheet.
    expect(RULES.some((rule) => /outline/.test(rule.body))).toBe(false)
  })
})
