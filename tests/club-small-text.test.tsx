// @vitest-environment jsdom
// The small text of the club editor and of the public multiplayer profile: text that explains or
// names something is 11px or more, and only a short uppercase seal goes down to 10px. The texts the
// editor dims or paints on a surface of its own read at WCAG 4.5:1 in both themes, the opacity of
// every ancestor included.
import './dom-setup'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { cleanup, render } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ClubCustomizer } from '../src/components/ClubCustomizer'
import { DEFAULT_CLUB_IDENTITY } from '../src/clubIdentity'
import type { ClubProfile } from '../src/clubProfile'
import { setLang } from '../src/i18n'
import { contrastRatio, createCssResolver, over, type CssResolver, type Rgba } from './css-computed'
import { declarations, parseRules, selectorsOf } from './css-rules'

vi.mock('../src/clubProfile', () => ({ saveClubProfile: vi.fn() }))

const read = (path: string) => readFileSync(resolve(__dirname, path), 'utf8')
const EDITOR = read('../src/components/ClubCustomizer.css')
const PROFILE = read('../src/screens/MultiplayerProfile.css')
const STYLESHEETS = [read('../src/index.css'), read('../src/components/ClubIdentity.css'), PROFILE, EDITOR]

// GRÁTIS, MEMBRO, PATRONO and ✓ PRONTO: one short uppercase word on a seal.
const SEALS = [
  '.club-room-preview>small',
  '.club-tier-tag',
  '.club-controls fieldset>.club-tier-tag',
  '.club-frame-options>button>small',
  '.club-frame-options>button>.club-option-lock',
  '.club-options .member-badge',
  '.club-profile-membership .member-badge',
]

/** Every font size of a stylesheet, the smallest bound of a clamp() included. A size it cannot read in px fails. */
const fontSizes = (css: string) => parseRules(css).filter((rule) => !rule.keyframes).flatMap((rule) =>
  declarations(rule.body).filter(({ property }) => /^font(-size)?$/i.test(property)).flatMap(({ property, value }) => {
    if (/^inherit$/i.test(value.trim())) return []
    const size = /^font$/i.test(property) ? /^(?:(?:normal|bold|italic|[1-9]00)\s+)*(clamp\([^()]*\)|[^\s/]+)/i.exec(value.trim())?.[1] : value.trim()
    const px = /^(\d*\.?\d+)px$/i.exec(size ?? '') ?? /^clamp\(\s*(\d*\.?\d+)px\s*,/i.exec(size ?? '')
    if (!px) throw new Error(`${rule.selector}: write the font size in px, or as clamp() with a px minimum (${value})`)
    return selectorsOf(rule.selector).map((selector) => ({ selector, px: Number(px[1]) }))
  }))

afterEach(() => {
  cleanup()
  delete document.documentElement.dataset.theme
})

describe('size of the small text', () => {
  it.each([['club editor', EDITOR], ['multiplayer profile', PROFILE]])('%s: 11px or more, 10px for a seal', (_name, css) => {
    const sizes = fontSizes(css)
    expect(sizes.length).toBeGreaterThan(10)
    expect(sizes.filter(({ selector, px }) => px < (SEALS.includes(selector) ? 10 : 11))).toEqual([])
  })
})

const freeOwner = {
  displayName: 'Craque', slug: 'craque', bio: '', theme: 'classic', isOwner: true, isMember: false, isPatron: false,
  identity: { ...DEFAULT_CLUB_IDENTITY, clubName: 'Atlético', stadium: 'Vila Nova' }, earnedTitles: [] as string[], equippedFrameKey: null, currentSeason: null,
} as ClubProfile

/** The contrast of a text on what shows behind it, dimmed by the opacity of each ancestor. */
function contrast(css: CssResolver, text: Element): number {
  const chain: Element[] = []
  for (let node: Element | null = text; node; node = node.parentElement) chain.unshift(node)
  let behind: Rgba = css.discPaint(document.documentElement)
  let dim = 1
  for (const node of chain) {
    dim *= Number(css.winners(node).get('opacity')?.value ?? 1)
    const own = css.background(node).color
    behind = over({ ...own, a: own.a * dim }, behind)
  }
  const ink = css.textColor(text)
  return contrastRatio(over({ ...ink, a: ink.a * dim }, behind), behind)
}

describe.each(['light', 'dark'] as const)('contrast in the club editor, %s theme', (theme) => {
  it.each([390, 1440])('reads at 4.5:1 or more at %i px', (width) => {
    setLang('pt')
    document.documentElement.dataset.theme = theme
    const { container } = render(<main className="app"><ClubCustomizer profile={freeOwner} medals={[]} onBack={() => {}} onSaved={() => {}} /></main>)
    const css = createCssResolver(STYLESHEETS, { width })
    const texts = {
      free: '#club-identity>.club-tier-tag',
      'locked frame': '.club-frame-options>button[aria-disabled=true]>span:last-of-type',
      'locked frame seal': '.club-frame-options>button[aria-disabled=true]>:is(small,.club-option-lock)',
      'locked crest': '#club-crest .club-options>button[aria-disabled=true]',
      'locked stadium': '#club-stadium .club-options>button[aria-disabled=true] .club-stadium>span',
      'locked theme': '#club-theme .club-options>button[aria-disabled=true]',
      'section kicker': '.club-preview .kicker',
      'group name': '.club-option-category',
      'profile stat': '.club-preview-stats small',
    }
    for (const [name, selector] of Object.entries(texts)) {
      const found = [...container.querySelectorAll(selector)]
      expect(found.length, name).toBeGreaterThan(0)
      for (const text of found) expect(contrast(css, text), `${name}: ${text.textContent}`).toBeGreaterThanOrEqual(4.5)
    }
  })
})
