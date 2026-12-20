// @vitest-environment jsdom
//
// What a Weekend League edition frame paints. An edition key can exist before the stylesheet has a
// palette for it (the settlement awards the frames of every edition), and an art frame without
// --art-paint and --art-fill paints nothing: a transparent border and no fill. So every edition
// key, of any number, must resolve to a border paint and a fill on every surface, and the palettes
// written by scripts/weekend-edition-palette.mjs must be the ones in the stylesheet.
import './dom-setup'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { playerFrameClasses } from '../src/components/playerFrameClasses'
import { multiplayerMedalFrameClass } from '../src/multiplayerMedals'
import { COLOUR, hexToRgb, luminance, weekendEditionPalette, weekendEditionSeals } from '../scripts/weekend-edition-palette.mjs'
import { contrastRatio, createCssResolver } from './css-computed'

const INDEX_CSS = readFileSync(resolve(__dirname, '../src/index.css'), 'utf8')

// The hue turn of each edition drawn by the script, in degrees from FDS #1 (silver-blue).
const EDITION_HUE_TURNS: Record<string, number> = { '005': 170, '006': -75, '007': 80, '008': -128 }
// The default palette keeps the hue of FDS #1 at this share of its saturation.
const DEFAULT_SATURATION = 0.14

const TIERS = ['champion', 'participant'] as const
const OWNERS = [['member', true], ['free', false]] as const
// 010 has no palette of its own; 137 stands for any edition to come.
const EDITIONS = ['001', '002', '003', '004', '005', '006', '007', '008', '009', '010', '137']

afterEach(() => {
  document.body.innerHTML = ''
  delete document.documentElement.dataset.theme
})

// Each surface that wears a frame, built with the classes the app gives it: the room seat
// (Multiplayer.tsx), the player frame (PlayerFrame: profile header, sheet, ranking) and the medal
// card (MultiplayerMedalGallery).
function surfaces(key: string, isMember: boolean) {
  const frame = playerFrameClasses(key, { isMember })
  const build = (className: string, iconClass: string) => {
    const element = document.createElement('div')
    element.className = className.replace(/\s+/g, ' ').trim()
    const icon = document.createElement('span')
    icon.className = iconClass
    element.append(icon)
    document.body.append(element)
    return { element, icon }
  }
  return {
    seat: build(`player-seat confirmed ${isMember ? 'is-member' : ''} ${frame} has-equipped-medal-frame`, 'player-seat-frame-icon'),
    playerFrame: build(`player-actions-profile-frame ${frame}`, 'player-seat-frame-icon player-actions-frame-medal'),
    card: build(`multiplayer-medal ${multiplayerMedalFrameClass(key)} ${isMember ? 'is-member-tuned' : ''}`, 'multiplayer-medal-icon'),
  }
}

describe('the paint of the Weekend League edition frames', () => {
  it.each(EDITIONS.flatMap((edition) => TIERS.map((tier) => [`weekend_${edition}_${tier}`] as const)))('%s paints a border and a fill on the seat, the player frame and the medal card', (key) => {
    for (const theme of ['light', 'dark']) {
      document.documentElement.dataset.theme = theme
      const resolver = createCssResolver([INDEX_CSS], { width: 390 })
      for (const [owner, isMember] of OWNERS) {
        for (const [surface, { element, icon }] of Object.entries(surfaces(key, isMember))) {
          const where = `${key} ${surface} ${owner} ${theme}`
          const { images } = resolver.background(element)
          // The fill (the art for members and Patrons, the paper for free owners) over the border paint.
          expect(images, where).toHaveLength(2)
          expect(images[0], where).toMatch(isMember ? /^url\("data:image\/svg\+xml/ : /^linear-gradient\(/)
          expect(images[1], where).toMatch(/^linear-gradient\(1[12][05]deg,#/)
          // The seal of a seat and of a player frame has its own colours in every frame, and its
          // glyph reads at 3:1 or more, the bar of the medal discs (medal-glyph-contrast.test.tsx).
          if (surface !== 'card') {
            const seal = resolver.background(icon).color
            expect(seal.a, where).toBe(1)
            expect(contrastRatio(resolver.textColor(icon), seal), where).toBeGreaterThanOrEqual(3)
          }
        }
        document.body.innerHTML = ''
      }
    }
  })

  it('gives each edition with a palette its own border paint, and every other edition the default one', () => {
    const resolver = createCssResolver([INDEX_CSS], { width: 390 })
    const paint = (key: string) => resolver.background(surfaces(key, true).card.element).images[1]
    for (const tier of TIERS) {
      const own = ['001', '002', '003', '004', '005', '006', '007', '008', '009'].map((edition) => paint(`weekend_${edition}_${tier}`))
      const fallback = paint(`weekend_010_${tier}`)
      expect(new Set([...own, fallback]).size, tier).toBe(10)
      expect(paint(`weekend_137_${tier}`), tier).toBe(fallback)
    }
  })
})

describe('scripts/weekend-edition-palette.mjs', () => {
  const colours = (css: string) => [...css.matchAll(COLOUR)].map((match) => match[2].toLowerCase())
  const first = { palette: weekendEditionPalette(INDEX_CSS, '001', 0), seals: weekendEditionSeals(INDEX_CSS, '001', 0) }
  const drawn = [
    ...Object.entries(EDITION_HUE_TURNS).map(([edition, turn]) => [`FDS #${Number(edition)}`, edition, turn, 1] as const),
    ['the default palette', 'edition', 0, DEFAULT_SATURATION] as const,
  ]

  it('reads the FDS #1 rules as they are', () => {
    expect(INDEX_CSS).toContain(first.palette)
    expect(INDEX_CSS).toContain(first.seals)
    expect(colours(first.palette)).toHaveLength(34)
    // The fourth seal colour is the #fff of the participant glyph: three digits, never turned.
    expect(colours(first.seals)).toHaveLength(3)
  })

  it.each(drawn)('writes the palette and the seal rules of %s as the stylesheet has them', (_, edition, turn, saturation) => {
    expect(INDEX_CSS).toContain(weekendEditionPalette(INDEX_CSS, edition, turn, saturation))
    expect(INDEX_CSS).toContain(weekendEditionSeals(INDEX_CSS, edition, turn, saturation))
  })

  // The reason the text of a new edition reads as on FDS #1: every colour keeps its luminance, so
  // every pair of colours keeps its contrast (to the rounding of a hex digit).
  it.each(drawn)('keeps the luminance of every FDS #1 colour in %s', (_, edition, turn, saturation) => {
    for (const [from, to] of [[first.palette, weekendEditionPalette(INDEX_CSS, edition, turn, saturation)], [first.seals, weekendEditionSeals(INDEX_CSS, edition, turn, saturation)]]) {
      const before = colours(from)
      const after = colours(to)
      expect(after).toHaveLength(before.length)
      before.forEach((colour, index) => {
        const [a, b] = [colour, after[index]].map((hex) => luminance(hexToRgb(hex) as [number, number, number]))
        expect((Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05), `${colour} -> ${after[index]}`).toBeLessThan(1.03)
        // The alpha of a shadow colour stays.
        expect(after[index].slice(6)).toBe(colour.slice(6))
      })
    }
  })

  it('turns the hue and leaves the white of the participant glyph alone', () => {
    const turned = colours(weekendEditionPalette(INDEX_CSS, '005', EDITION_HUE_TURNS['005']))
    expect(turned).not.toEqual(colours(first.palette))
    expect(weekendEditionSeals(INDEX_CSS, '005', EDITION_HUE_TURNS['005'])).toContain('color:#fff}')
  })
})
