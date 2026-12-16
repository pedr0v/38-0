// The keyboard ring takes its color from `--focus-ring`, and a ring that keeps the yellow says why.
//
// About 30 focus rules drew `outline: Npx solid var(--yellow)`. On the light paper that yellow holds
// 1.5:1 (--paper) and 1.7:1 (--paper-card), short of the 3:1 of WCAG 1.4.11. The rings on the paper
// now read `--focus-ring` (the dark green of the account drawer's ring); the rings drawn on a dark or
// green surface (the Patron card, the night pitch, the pitch-colored lobby cards, the draft tray)
// keep the yellow, each with a `Keep yellow:` comment saying which surface and what it measures there. A
// new rule that paints a ring yellow without that marker fails here.
import { readFileSync, readdirSync } from 'node:fs'
import { join, relative, resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { contrastRatio, parseColor, type Rgba } from './css-computed'
import { declarations, parseRules, selectorsOf } from './css-rules'

const ROOT = resolve(__dirname, '..')
const SRC = join(ROOT, 'src')
const read = (path: string) => readFileSync(join(ROOT, path), 'utf8')

const CSS_FILES = (readdirSync(SRC, { recursive: true }) as string[])
  .filter((path) => path.endsWith('.css'))
  .map((path) => relative(ROOT, join(SRC, path)))
  .sort()

const YELLOW_OUTLINE = /outline(?:-color)?\s*:[^;}]*var\(--yellow\)/g
/** The marker of an exception, with its reason. A comment that only mentions the color is not one. */
const KEEP_YELLOW = /\bKeep yellow:\s*(?!\*\/)\S/

/**
 * The outlines that paint `var(--yellow)` with no `Keep yellow:` comment between the end of the previous
 * rule and the declaration (above the selector, or inside the rule before the line).
 */
export function unexplainedYellowRings(css: string): string[] {
  const found: string[] = []
  for (const match of css.matchAll(YELLOW_OUTLINE)) {
    const at = match.index ?? 0
    const start = css.lastIndexOf('}', at) + 1
    const before = css.slice(start, at)
    const comments = before.match(/\/\*[\s\S]*?\*\//g) ?? []
    if (!comments.some((comment) => KEEP_YELLOW.test(comment))) {
      const line = css.slice(0, at).split('\n').length
      found.push(`${line}: ${css.slice(start, at + match[0].length).trim().replace(/\s+/g, ' ')}`)
    }
  }
  return found
}

/** The custom properties of one theme block of index.css, resolved one `var()` deep. */
function themeTokens(theme: 'light' | 'dark'): Record<string, string> {
  const rules = parseRules(read('src/index.css')).filter((rule) => !rule.media)
  const pick = (selector: string) => Object.fromEntries(rules
    .filter((rule) => rule.selector === selector)
    .flatMap((rule) => declarations(rule.body))
    .filter(({ property }) => property.startsWith('--'))
    .map(({ property, value }) => [property, value]))
  const tokens = theme === 'light' ? pick(':root') : { ...pick(':root'), ...pick(":root[data-theme='dark']") }
  return Object.fromEntries(Object.entries(tokens).map(([name, value]) => {
    const ref = /^var\((--[\w-]+)\)$/.exec(value)?.[1]
    return [name, ref ? tokens[ref] : value]
  }))
}

const BLACK: Rgba = { r: 0, g: 0, b: 0, a: 1 }
const color = (tokens: Record<string, string>, name: string): Rgba => {
  const parsed = parseColor(tokens[name] ?? '', BLACK)
  if (!parsed) throw new Error(`${name} is not a color: ${tokens[name]}`)
  return parsed
}

describe('the focus ring token', () => {
  it.each(['light', 'dark'] as const)('is set in the %s theme and holds 3:1 on every paper of the page', (theme) => {
    const tokens = themeTokens(theme)
    expect(tokens['--focus-ring']).toBeDefined()
    for (const paper of ['--paper', '--paper-card', '--paper-dark']) {
      expect(contrastRatio(color(tokens, '--focus-ring'), color(tokens, paper)), `${theme} ${paper}`).toBeGreaterThanOrEqual(3)
    }
  })

  it('is the ring of the account drawer, so a ring outside it looks the same', () => {
    for (const theme of ['light', 'dark'] as const) {
      const tokens = themeTokens(theme)
      expect(tokens['--focus-ring']).toBe(tokens['--green-dark'])
    }
  })
})

describe('the yellow focus rings', () => {
  it('each say why they stay yellow', () => {
    const offenders = CSS_FILES.flatMap((path) => unexplainedYellowRings(read(path)).map((where) => `${path}:${where}`))
    expect(offenders).toEqual([])
  })

  it('the guard catches a yellow ring without a reason, inline or in a block', () => {
    expect(unexplainedYellowRings('.a:focus-visible { outline: 3px solid var(--yellow); }')).toHaveLength(1)
    expect(unexplainedYellowRings('/* The pitch. */\n.a:focus-visible {\n  outline-color: var(--yellow);\n}')).toHaveLength(1)
    expect(unexplainedYellowRings('/* Keep yellow: the card is night blue. */\n.a:focus-visible { outline: 3px solid var(--yellow); }\n.b:focus-visible { outline: 2px solid var(--yellow); }')).toHaveLength(1)
    expect(unexplainedYellowRings('.a:focus-visible {\n  /* Keep yellow: on the pitch. */\n  outline: 3px solid var(--yellow);\n}')).toEqual([])
  })

  it('the guard takes only the marker with a reason, not a comment that mentions the color', () => {
    const ring = '.a:focus-visible { outline: 3px solid var(--yellow); }'
    for (const comment of ['/* The yellow ring of the card. */', '/* It used to be yellow: 1.7:1. */', '/* Do not keep yellow. */', '/* Keep yellow: */', '/* Keep yellow:*/']) {
      expect(unexplainedYellowRings(`${comment}\n${ring}`), comment).toHaveLength(1)
    }
    expect(unexplainedYellowRings(`/* Keep yellow: the card is night blue. */\n${ring}`)).toEqual([])
  })
})

describe('the legal links of a subscription', () => {
  const rules = [...parseRules(read('src/components/SubscriptionDisclosure.css')), ...parseRules(read('src/index.css'))]
  const outlineOf = (selector: string, property: string) => rules
    .filter((rule) => !rule.media && selectorsOf(rule.selector).includes(selector))
    .flatMap((rule) => declarations(rule.body))
    .find((declaration) => declaration.property === property)?.value

  // The plans page and the member offer drew the browser's own ring there, 2.8-3.1:1 on the dark theme.
  it.each([
    '.subscription-disclosure a:focus-visible',
    '.subscription-disclosure .link-btn:focus-visible',
  ])('draw the ring of the token outside the account drawer (%s)', (selector) => {
    expect(outlineOf(selector, 'outline')).toBe('3px solid var(--focus-ring)')
    expect(outlineOf(selector, 'outline-offset')).toBe('2px')
  })

  it('keep the yellow on the night card of the Patron, where the dark green holds 1.6:1', () => {
    expect(outlineOf('.plan-card-patron .subscription-disclosure a:focus-visible', 'outline-color')).toBe('var(--yellow)')
    const night = parseColor('#241d10', BLACK)!
    for (const theme of ['light', 'dark'] as const) {
      const tokens = themeTokens(theme)
      expect(contrastRatio(color(tokens, '--yellow'), night)).toBeGreaterThanOrEqual(3)
      if (theme === 'light') expect(contrastRatio(color(tokens, '--focus-ring'), night)).toBeLessThan(3)
    }
  })
})

describe('the Daily hero of the Jogar tab', () => {
  // The Home's own rule paints every ring of `.home-1a` with the token, and the hero is the day green in
  // both themes: the token held 1.6:1 (light) and 2.9:1 (dark) on it, the yellow 3.2:1.
  const rules = parseRules(read('src/screens/Home.css'))
  const outlineColorOf = (selector: string) => rules
    .filter((rule) => !rule.media && selectorsOf(rule.selector).includes(selector))
    .flatMap((rule) => declarations(rule.body))
    .find((declaration) => declaration.property === 'outline-color')?.value

  it.each(['.home-1a .jogar-hero button:focus-visible', '.home-1a .jogar-hero a:focus-visible'])('keeps the yellow ring (%s)', (selector) => {
    expect(outlineColorOf(selector)).toBe('var(--yellow)')
    const hero = parseColor('#19713a', BLACK)!
    for (const theme of ['light', 'dark'] as const) {
      const tokens = themeTokens(theme)
      expect(contrastRatio(color(tokens, '--yellow'), hero)).toBeGreaterThanOrEqual(3)
      expect(contrastRatio(color(tokens, '--focus-ring'), hero)).toBeLessThan(3)
    }
  })
})
