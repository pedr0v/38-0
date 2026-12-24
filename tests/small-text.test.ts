// No text under 10px. Text that explains or names something takes 11px or more, and only a short
// seal in capitals may go down to 10px.
import { describe, expect, it } from 'vitest'
import { readFileSync, readdirSync } from 'node:fs'
import { resolve } from 'node:path'
import { declarations, flatRules, selectorsOf, splitTopLevel } from './css-rules'

const ROOT = resolve(__dirname, '..')
const SMALLEST = 10

const HOW_TO_FIX = `text under ${SMALLEST}px is too small to read. Give it 11px or more, or ${SMALLEST}px when it is a short seal in capitals.
If it does not fit, change the space around it or let it wrap. Do not add it to the exceptions: that list only shrinks.`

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

/** The smallest size in px a font size may have, or null when it depends on the parent (em, %, a token). */
function smallestPx(size: string): number | null {
  const call = /^(clamp|min|max)\((.*)\)$/.exec(size)
  if (call) {
    const parts = splitTopLevel(call[2]).map(smallestPx)
    if (call[1] === 'clamp') return parts[0]
    const known = parts.filter((part) => part !== null)
    if (known.length === 0) return null
    return call[1] === 'min' ? Math.min(...known) : Math.max(...known)
  }
  const length = /^(\d*\.?\d+)(px|rem)$/.exec(size)
  return length ? Number(length[1]) * (length[2] === 'rem' ? 16 : 1) : null
}

/** The size in a `font` shorthand: the first length, before the line height. */
const shorthandSize = (font: string) => /(?:^|\s)((?:clamp|min|max)\(.*?\)(?=[\s/])|\d*\.?\d+(?:px|rem|em|%))(?=[\s/])/.exec(font)?.[1] ?? ''

/** Every selector of a CSS text that sets a font under 10px, with its size. */
function smallText(css: string): Array<{ selector: string; px: number }> {
  return flatRules(css).flatMap((rule) => declarations(rule.body).flatMap(({ property, value }) => {
    if (property !== 'font' && property !== 'font-size') return []
    const plain = value.replace(/\s*!important$/, '')
    const px = smallestPx(property === 'font' ? shorthandSize(plain) : plain)
    return px !== null && px > 0 && px < SMALLEST ? selectorsOf(rule.selector).map((selector) => ({ selector, px })) : []
  }))
}

const FILES = readdirSync(resolve(ROOT, 'src'), { recursive: true, encoding: 'utf8' })
  .filter((path) => path.endsWith('.css')).map((path) => `src/${path}`).sort()
const FOUND = FILES.flatMap((file) => smallText(readFileSync(resolve(ROOT, file), 'utf8')).map((small) => ({ file, ...small })))

describe('small text', () => {
  it('writes no text under 10px', () => {
    const excused = (file: string, selector: string) => [DRAWN_SYMBOLS, CLUB_PROFILE].some((list) => list[file]?.includes(selector))
    const small = FOUND.filter(({ file, selector }) => !excused(file, selector)).map(({ file, selector, px }) => `${file}: ${selector} (${px}px)`)
    expect(small, HOW_TO_FIX).toEqual([])
  })

  it('keeps only the exceptions that are still in use', () => {
    const stale = Object.entries(DRAWN_SYMBOLS).flatMap(([file, selectors]) => selectors
      .filter((selector) => !FOUND.some((small) => small.file === file && small.selector === selector)).map((selector) => `${file}: ${selector}`))
    expect(stale, 'These rules no longer set a font under 10px. Remove them from DRAWN_SYMBOLS.').toEqual([])
    expect(Object.values(DRAWN_SYMBOLS).flat().length, HOW_TO_FIX).toBeLessThanOrEqual(18)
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
  ])('finds %s', (_, css, px) => {
    expect(smallText(css)).toEqual([{ selector: '.a', px }])
  })

  it('leaves the sizes of 10px and more, the hidden text and the relative sizes', () => {
    expect(smallText(`.a { font-size: 10px } .b { font: 400 11px/1 'Anton' } .c { font-size: 0 } .d { font-size: 0.8em }
      .e { font: inherit } .f { font-size: clamp(10px, 0.4em, 12px) } .g { font: 26px/1 'Anton', sans-serif } /* .h { font-size: 8px } */`)).toEqual([])
  })
})
