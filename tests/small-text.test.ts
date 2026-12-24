// No text under 10px. Text that explains or names something takes 11px or more, and only a short
// seal in capitals may go down to 10px.
import { describe, expect, it } from 'vitest'
import { readFileSync, readdirSync } from 'node:fs'
import { resolve } from 'node:path'
import { declarations, flatRules, selectorsOf, splitTopLevel } from './css-rules'

const ROOT = resolve(__dirname, '..')
const SMALLEST = 10

const HOW_TO_FIX = `text under ${SMALLEST}px is too small to read. Give it 11px or more, or ${SMALLEST}px when it is a short seal in capitals.
If it does not fit, change the space around it or let it wrap. Do not add it to the exceptions: that list only shrinks.
Write the size in px or rem, or as a clamp() with a floor in px. A size this test cannot read (calc(), var(), vw, pt...) fails too.`

/** Symbols drawn in the frames and medals: art, not text. Never add an entry. */
const DRAWN_SYMBOLS: Record<string, string[]> = {
  'src/index.css': [
    ...['weekend-black', 'series-s5', 'series-s6', 'arena-season-5', 'black-2026'].flatMap((frame) => [
      `.player-seat.is-${frame}-frame .player-seat-frame-icon::after`,
      `.multiplayer-medal.is-${frame}-frame .multiplayer-medal-icon::after`,
      `.player-actions-profile-frame.has-equipped-frame.is-${frame}-frame::after`,
    ]),
    '.multiplayer-medal-grid.is-compact .multiplayer-medal.is-weekend-black-frame .multiplayer-medal-icon::after',
  ],
  'src/components/RankingTable.css': ['.ranking-avatar .player-seat-frame-icon', '.ranking-avatar .player-frame-medal-seal.is-seat'],
}

/** The club profile and its editor grow in a change of their own. Delete this list with it. */
const CLUB_PROFILE: Record<string, string[]> = {
  'src/components/ClubCustomizer.css': [
    '.club-preview-stats small',
    '.club-options small',
    '.club-controls fieldset>.club-tier-tag',
    '.club-frame-options>button>small',
    '.club-options .club-stadium>span',
    '.club-broadcast-preview>.club-stadium',
    '.club-broadcast-preview>small',
    '.club-frame-options>button>.club-option-lock',
    '.club-option-category .member-badge',
  ],
  'src/screens/MultiplayerProfile.css': ['.club-profile-page .multiplayer-profile-stats article span'],
}

/** Sizes the test cannot read, checked by hand: each one stays at 10px or more where it is used. */
const CHECKED_BY_HAND: Record<string, Record<string, string>> = {
  // The tokens are read by a test below.
  'src/components/appShell/AppShell.css': { '.app-rail-logo': 'var(--rail-logo)', '.app-rail-item': 'var(--rail-label)' },
  // One line of a drawer at 360px: 22px on a 320px screen.
  'src/components/AccountModal.css': { '.account-drawer .account-signin-hero.is-checkout .account-signin-title': 'min(32px, 6.9vw)' },
  // Shrinks a long value to its card; the grid makes the card as wide as the value outside the phone.
  'src/screens/AdminDashboard.css': { '.admin-analytics-stat-value': 'min(var(--admin-stat-value-size, 34px), 100cqi / var(--admin-stat-ems, 5))' },
}
const TOKENS = ['--rail-logo', '--rail-label', '--admin-stat-value-size']

/** Sizes relative to the parent on purpose: the text they scale is checked where it gets its size. */
const isRelative = (size: string) => size === 'inherit' || /^\d*\.?\d+(em|%)$/.test(size)

/** The smallest size in px a font size may have, or null when it cannot be read. */
function smallestPx(size: string): number | null {
  const call = /^(clamp|min|max)\((.*)\)$/.exec(size)
  if (call) {
    const parts = splitTopLevel(call[2]).map(smallestPx)
    if (call[1] === 'clamp') return parts[0]
    const known = parts.filter((part) => part !== null)
    if (known.length === 0) return null
    if (call[1] === 'max') return Math.max(...known)
    // An unread part can only make min() smaller.
    return known.length === parts.length || Math.min(...known) < SMALLEST ? Math.min(...known) : null
  }
  if (size === '0') return 0
  const length = /^(\d*\.?\d+)(px|rem)$/.exec(size)
  return length ? Number(length[1]) * (length[2] === 'rem' ? 16 : 1) : null
}

/** The size in a `font` shorthand: the first word that is not a style or a weight, before the line height. */
function shorthandSize(font: string): string {
  let depth = 0
  const words = [...font].map((char) => {
    depth += char === '(' ? 1 : char === ')' ? -1 : 0
    return depth === 0 && /[\s/]/.test(char) ? '\n' : char
  }).join('').split('\n')
  return words.find((word) => !/^(|\d+|normal|italic|oblique|small-caps|bold|bolder|lighter)$/.test(word)) ?? font
}

/** Every selector of a CSS text that sets a font under 10px or a size that cannot be read (`px` is null). */
function smallText(css: string): Array<{ selector: string; size: string; px: number | null }> {
  return flatRules(css).flatMap((rule) => declarations(rule.body).flatMap((declaration) => {
    const property = declaration.property.toLowerCase()
    if (property !== 'font' && property !== 'font-size') return []
    const plain = declaration.value.toLowerCase().replace(/\s*!important$/, '')
    const size = property === 'font' ? shorthandSize(plain) : plain
    if (isRelative(size)) return []
    const px = smallestPx(size)
    // A size of 0 hides the text on purpose.
    return px === null || (px > 0 && px < SMALLEST) ? selectorsOf(rule.selector).map((selector) => ({ selector, size, px })) : []
  }))
}

const FILES = readdirSync(resolve(ROOT, 'src'), { recursive: true, encoding: 'utf8' })
  .filter((path) => path.endsWith('.css')).map((path) => `src/${path}`).sort()
const FOUND = FILES.flatMap((file) => smallText(readFileSync(resolve(ROOT, file), 'utf8')).map((small) => ({ file, ...small })))

describe('small text', () => {
  it('writes no text under 10px', () => {
    const excused = ({ file, selector, size, px }: (typeof FOUND)[number]) => px === null
      ? CHECKED_BY_HAND[file]?.[selector] === size
      : [DRAWN_SYMBOLS, CLUB_PROFILE].some((list) => list[file]?.includes(selector))
    const small = FOUND.filter((found) => !excused(found)).map(({ file, selector, size, px }) => `${file}: ${selector} (${px === null ? `cannot read ${size}` : `${px}px`})`)
    expect(small, HOW_TO_FIX).toEqual([])
  })

  it('keeps only the exceptions that are still in use', () => {
    const stale = Object.entries(DRAWN_SYMBOLS).flatMap(([file, selectors]) => selectors
      .filter((selector) => !FOUND.some((small) => small.file === file && small.selector === selector && small.px !== null)).map((selector) => `${file}: ${selector}`))
    expect(stale, 'These rules no longer set a font under 10px. Remove them from DRAWN_SYMBOLS.').toEqual([])
    expect(Object.values(DRAWN_SYMBOLS).flat().length, HOW_TO_FIX).toBeLessThanOrEqual(18)
    const unread = Object.entries(CHECKED_BY_HAND).flatMap(([file, sizes]) => Object.entries(sizes)
      .filter(([selector, size]) => !FOUND.some((found) => found.file === file && found.selector === selector && found.size === size)).map(([selector]) => `${file}: ${selector}`))
    expect(unread, 'These sizes changed or are gone. Check them again or remove them from CHECKED_BY_HAND.').toEqual([])
  })

  it.each(TOKENS)('keeps the token %s at 10px or more', (token) => {
    const sizes = FILES.flatMap((file) => flatRules(readFileSync(resolve(ROOT, file), 'utf8')))
      .flatMap((rule) => declarations(rule.body)).filter(({ property }) => property === token).map(({ value }) => value)
    expect(sizes.length).toBeGreaterThan(0)
    expect(sizes.filter((size) => (smallestPx(size) ?? 0) < SMALLEST), HOW_TO_FIX).toEqual([])
  })

  it('gives the member badge its size in the shared rule only', () => {
    const sized = FILES.filter((file) => !(file in CLUB_PROFILE)).flatMap((file) => flatRules(readFileSync(resolve(ROOT, file), 'utf8'))
      .filter((rule) => declarations(rule.body).some(({ property }) => property === 'font' || property === 'font-size'))
      .flatMap((rule) => selectorsOf(rule.selector))
      .filter((selector) => /\.(member-badge|patron-badge|large-display-badge)(?![\w-])/.test(selector.replace(/:not\([^)]*\)/g, '')))
      .map((selector) => `${file}: ${selector}`))
    expect(sized, 'The badge has one size on every screen: change .member-badge, not a copy of it.').toEqual(['src/index.css: .member-badge'])
  })

  it.each([
    ['a plain size', '.a { font-size: 9px }', 9],
    ['the shorthand', ".a { font: 700 9.5px/1.2 'Courier Prime', monospace }", 9.5],
    ['an important shorthand', '.a { font: 700 9px/1 monospace !important }', 9],
    ['the floor of a clamp', '.a { font-size: clamp(8px, 0.34em, 11px) }', 8],
    ['a clamp in the shorthand', '.a { font: 700 clamp(9px, 2vw, 12px)/1 monospace }', 9],
    ['a rem size', '.a { font-size: 0.5rem }', 8],
    ['a rule inside a media query', '@media (max-width: 640px) { .a { font-size: 9px } }', 9],
    ['a rule inside a container', '@container (width < 300px) { .a { font-size: 9px } }', 9],
    ['a unit in capitals', '.a { font-size: 8PX }', 8],
    ['a property in capitals', '.a { FONT-SIZE: 8px }', 8],
    ['a capped size', '.a { font-size: min(8px, 6vw) }', 8],
    ['a cap over a small size', '.a { font-size: min(12px, 8px) }', 8],
  ])('finds %s', (_, css, px) => {
    expect(smallText(css)).toEqual([expect.objectContaining({ selector: '.a', px })])
  })

  it.each([
    ['calc()', '.a { font-size: calc(8px) }', 'calc(8px)'],
    ['a token', '.a { font-size: var(--x) }', 'var(--x)'],
    ['a token with a fallback', '.a { font-size: var(--x, 12px) }', 'var(--x, 12px)'],
    ['points', '.a { font-size: 6pt }', '6pt'],
    ['a size of the window', '.a { font-size: 2vw }', '2vw'],
    ['a keyword', '.a { font-size: xx-small }', 'xx-small'],
    ['a cap with no floor', '.a { font-size: min(12px, 2vw) }', 'min(12px, 2vw)'],
    ['a clamp with a floor of the window', '.a { font-size: clamp(2vw, 11px, 12px) }', 'clamp(2vw, 11px, 12px)'],
    ['calc() in the shorthand', '.a { font: 700 calc(4px + 4px)/1.2 monospace }', 'calc(4px + 4px)'],
    ['a token in the shorthand', '.a { font: italic 700 var(--x)/1 monospace }', 'var(--x)'],
    ['points in the shorthand', '.a { font: 6pt monospace }', '6pt'],
    ['a whole shorthand in a token', '.a { font: var(--label) }', 'var(--label)'],
    ['a system font', '.a { font: caption }', 'caption'],
  ])('refuses %s, which it cannot read', (_, css, size) => {
    expect(smallText(css)).toEqual([{ selector: '.a', size, px: null }])
  })

  it('leaves the sizes of 10px and more, the hidden text and the relative sizes', () => {
    expect(smallText(`.a { font-size: 10px } .b { font: 400 11px/1 'Anton' } .c { font-size: 0 } .d { font-size: 0.8em } .i { font-size: 90% } .j { font-size: INHERIT } .k { font: 700 0.9em/1 monospace }
      .l { font: italic small-caps 700 12px / 1 monospace } .m { font-size: clamp(14px, calc((100vw - 60px) / 17.55), 21px) } .n { font-size: max(2vw, 11px) }
      .e { font: inherit } .f { font-size: clamp(10px, 0.4em, 12px) } .g { font: 26px/1 'Anton', sans-serif } /* .h { font-size: 8px } */`)).toEqual([])
  })
})
