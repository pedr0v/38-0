// @vitest-environment jsdom
import './dom-setup'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { cleanup, render } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import { MultiplayerMedalGallery } from '../src/components/MultiplayerMedalGallery'
import { ClubProfileIdentity } from '../src/components/ClubProfileIdentity'
import { PlayerFrame } from '../src/components/PlayerFrame'
import { playerFrameClasses } from '../src/components/playerFrameClasses'
import { DEFAULT_CLUB_IDENTITY } from '../src/clubIdentity'
import { setLang } from '../src/i18n'
import {
  MULTIPLAYER_BLACK_2026_FRAME_KEY,
  multiplayerFrameClass,
  multiplayerFrameLabel,
  multiplayerMedalDescription,
  multiplayerMedalIcon,
  multiplayerMedalLabel,
  multiplayerPlayerFrameKey,
  type MultiplayerMedalAward,
} from '../src/multiplayerMedals'
import { animationOf, cascade } from './css-cascade'
import { declarations, parseRules, selectorsOf } from './css-rules'

afterEach(() => {
  cleanup()
  setLang('pt')
})

const KEY = MULTIPLAYER_BLACK_2026_FRAME_KEY
// 0179 awards the frame with this season key and no rank.
const award = (equipped = false): MultiplayerMedalAward => ({
  id: 'black-2026', medalKey: KEY, seasonKey: 'black-2026', finalRank: null, awardedAt: '2026-11-12T03:00:00Z', equipped,
})

describe('Black 26 frame', () => {
  it('is the black_2026 medal of 0179, worn as an art frame', () => {
    expect(KEY).toBe('black_2026')
    expect(multiplayerPlayerFrameKey({ is_member: false, is_patron: false, equipped_frame_key: KEY })).toBe(KEY)
    expect(multiplayerFrameClass(KEY)).toBe('is-art-frame is-black-2026-frame')
    expect(multiplayerFrameLabel(KEY)).toBe('Black 26')
    expect(multiplayerMedalLabel(KEY)).toBe('Black 26')
    expect(multiplayerMedalIcon(KEY)).toBe('26')
  })

  it('says how it was earned, and that it cannot be earned after the campaign, in every language', () => {
    for (const [lang, earned, closed] of [
      ['pt', 'Black Friday 2026', 'não pode mais ser conquistada'],
      ['en', 'Black Friday 2026', 'can no longer be earned'],
      ['es', 'Black Friday 2026', 'ya no se puede conseguir'],
    ] as const) {
      setLang(lang)
      expect(multiplayerMedalDescription(KEY), lang).toContain(earned)
      expect(multiplayerMedalDescription(KEY), lang).toContain(closed)
      expect(multiplayerFrameLabel(KEY), lang).toBe('Black 26')
    }
  })

  it('animates for members and Patrons only', () => {
    expect(playerFrameClasses(KEY, { isMember: true })).toContain('is-member-tuned')
    expect(playerFrameClasses(KEY, { isMember: false, isPatron: true })).toContain('is-member-tuned')
    expect(playerFrameClasses(KEY, { isMember: false, isPatron: false })).not.toContain('is-member-tuned')
  })

  it('renders the card with the 26 seal and no rank, and the player frame', () => {
    const view = render(<MultiplayerMedalGallery medals={[award(true)]} isMember />)
    const card = view.container.querySelector('.multiplayer-medal:not(.is-member-frame-option)')!
    expect(card.className).toContain('is-art-frame is-black-2026-frame')
    expect(card.className).toContain('is-member-tuned')
    expect(card.querySelector('.multiplayer-medal-icon')?.textContent).toBe('26')
    expect(card.querySelector('.multiplayer-medal-copy strong')?.textContent).toBe('Black 26')
    // A campaign frame has no rank line.
    expect(card.querySelector('.multiplayer-medal-copy small')).toBeNull()
    view.unmount()

    const frame = render(<PlayerFrame frameKey={KEY} isMember={false}><span>CR</span></PlayerFrame>)
      .container.querySelector('.player-actions-profile-frame')!
    expect(frame.className).toContain('has-equipped-frame is-art-frame is-black-2026-frame')
    expect(frame.className).not.toContain('is-member-tuned')
    expect(frame.querySelector('.player-actions-frame-medal')?.textContent).toBe('26')
  })
})

// The Black 26 CSS lives in one block of index.css, between its opening and closing comments.
const css = readFileSync(resolve(__dirname, '../src/index.css'), 'utf8')
const START = '/* Black 26 (black_2026, migration 0179)'
const END = '/* End of the Black 26 frame art. */'
const block = css.slice(css.indexOf(START), css.indexOf(END))
const rules = parseRules(block)
const allRules = parseRules(css)
// The declarations of the one rule whose (first) selector is this one.
const declared = (selector: string) => {
  const found = rules.filter((rule) => rule.media === null && selectorsOf(rule.selector)[0] === selector)
  expect(found, selector).toHaveLength(1)
  return Object.fromEntries(declarations(found[0].body).map(({ property, value }) => [property, value]))
}

// WCAG contrast of two sRGB colours.
const rgb = (hex: string) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16))
const mix = (a: number[], b: number[], share: number) => a.map((value, i) => value * share + b[i] * (1 - share))
const luminance = (color: number[]) => {
  const [r, g, b] = color.map((value) => {
    const c = value / 255
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4
  })
  return 0.2126 * r + 0.7152 * g + 0.0722 * b
}
const contrast = (a: number[], b: number[]) => {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x)
  return (hi + 0.05) / (lo + 0.05)
}

describe('Black 26 frame CSS', () => {
  const BASE = '.is-black-2026-frame'
  const MEMBER = ':is(.player-seat,.player-actions-profile-frame,.multiplayer-medal).is-member-tuned.is-art-frame.is-black-2026-frame'

  it('keeps every Black 26 rule in one block that names the Black 26 class', () => {
    expect(css.indexOf(START)).toBeGreaterThan(0)
    expect(css.indexOf(END)).toBeGreaterThan(css.indexOf(START))
    expect(rules.length).toBeGreaterThan(20)
    for (const rule of rules.filter((r) => !r.keyframes)) {
      for (const selector of selectorsOf(rule.selector)) expect(selector).toContain('.is-black-2026-frame')
    }
    const outside = css.slice(0, css.indexOf(START)) + css.slice(css.indexOf(END))
    expect(outside).not.toContain('is-black-2026-frame')
    expect(outside).not.toContain('black-2026-sheen')
  })

  it('animates only transform and opacity, with its own keyframes', () => {
    const keyframes = rules.filter((rule) => rule.keyframes)
    expect(keyframes.map((rule) => rule.selector).sort()).toEqual(['@keyframes black-2026-neon', '@keyframes black-2026-sheen'])
    for (const rule of keyframes) {
      for (const [, body] of rule.body.matchAll(/[^{}]+\{([^}]*)\}/g)) {
        for (const { property } of declarations(body)) expect(['transform', 'opacity']).toContain(property)
      }
    }
    const animations = rules.filter((rule) => !rule.keyframes).flatMap((rule) => declarations(rule.body)
      .filter((declaration) => declaration.property === 'animation' && declaration.value !== 'none'))
    expect(animations.length).toBe(3)
    for (const { value } of animations) expect(value).toMatch(/^black-2026-(sheen|neon) \d+(\.\d+)?s ease-in-out infinite$/)
    // The neon dims to 40% at most, and the sheen rests out of the box.
    expect(block).toContain('@keyframes black-2026-neon{0%,100%{opacity:1}50%{opacity:.4}}')
    expect(block).toMatch(/0%\{transform:translateX\(-110%\)\}/)
  })

  it('stops every Black 26 animation under reduced motion, with the same selectors', () => {
    const animated = rules.filter((rule) => rule.media === null && !rule.keyframes
      && declarations(rule.body).some((declaration) => declaration.property === 'animation' && declaration.value !== 'none'))
      .flatMap((rule) => selectorsOf(rule.selector))
    const reduced = rules.filter((rule) => rule.media?.includes('prefers-reduced-motion:reduce')
      && declarations(rule.body).some((declaration) => declaration.property === 'animation' && declaration.value === 'none'))
      .flatMap((rule) => selectorsOf(rule.selector))
    expect(animated).toHaveLength(3)
    for (const selector of animated) expect(reduced).toContain(selector)
  })

  it('seals the frame with the BLACK plaque under the 26 disc, and BLACK 26 on a player frame', () => {
    const plaque = rules.find((rule) => declarations(rule.body).some((declaration) => declaration.property === 'content' && declaration.value === '"BLACK" / ""'))
    expect(plaque).toBeDefined()
    expect(selectorsOf(plaque!.selector)).toEqual([
      '.player-seat.is-black-2026-frame .player-seat-frame-icon::after',
      '.multiplayer-medal.is-black-2026-frame .multiplayer-medal-icon::after',
      '.player-actions-profile-frame.has-equipped-frame.is-black-2026-frame::after',
    ])
    expect(declared('.player-actions-profile-frame.has-equipped-frame.is-black-2026-frame::after').content).toBe('"BLACK 26" / ""')
    expect(declared('.ranking-avatar.player-actions-profile-frame.has-equipped-frame.is-black-2026-frame::after').content).toBe('none')
    // No other frame is sealed with the campaign.
    expect(css.slice(0, css.indexOf(START))).not.toMatch(/content:\s*"BLACK/)
  })

  it('paints the campaign colours: black satin, the campaign gold, cream text', () => {
    const base = declared(BASE)
    expect(base['--b26-black']).toBe('#0d0d0d')
    expect(base['--b26-gold']).toBe('#ffd23f')
    expect(base['--b26-text']).toBe('#f6f1e3')
    expect(readFileSync(resolve(__dirname, '../src/components/BlackFridayBand.css'), 'utf8')).toMatch(/#0d0d0d[\s\S]*#ffd23f[\s\S]*#f6f1e3|#0d0d0d[\s\S]*#f6f1e3[\s\S]*#ffd23f/)
    const member = declared(MEMBER)
    expect(selectorsOf(member['background-image'])).toEqual(['var(--b26-shade)', 'var(--b26-stripes)', 'var(--b26-light)', 'var(--art-fill)', 'var(--art-paint)'])
    expect(member.animation).toBe('none')
    expect(member['background-size']).toBe('100% 100%')
  })

  it('keeps the name, the status and the seal legible on the satin, also under the gold light', () => {
    const base = declared(BASE)
    const black = rgb(base['--b26-black'])
    const gold = rgb(base['--b26-gold'])
    const light = Number(/var\(--b26-gold\) (\d+)%/.exec(base['--b26-light'])![1]) / 100
    const lit = mix(gold, black, light)
    const confirmed = rgb(declared('.player-seat.confirmed.is-art-frame.is-black-2026-frame.is-member-tuned .seat-status').color)
    for (const [name, color] of [
      ['cream text', rgb(base['--b26-text'])],
      ['soft status', rgb(base['--b26-soft'])],
      ['gold member name and 26', gold],
      ['confirmed status', confirmed],
    ] as const) {
      expect(contrast(color, black), `${name} on black`).toBeGreaterThanOrEqual(7)
      expect(contrast(color, lit), `${name} under the light`).toBeGreaterThanOrEqual(4.5)
    }
    // The plaque: black on the campaign gold.
    expect(contrast(black, gold)).toBeGreaterThanOrEqual(7)
  })

  it('keeps the free card accent legible on the paper of both themes', () => {
    const base = declared(BASE)
    expect(base['--medal-accent']).toBe('color-mix(in srgb,var(--b26-ochre) 55%,var(--ink))')
    const token = (theme: string, name: string) => rgb(new RegExp(`${theme.replace(/[[\]]/g, '\\$&')}\\s*\\{[^}]*${name}:\\s*(#[0-9a-f]{6})`).exec(css)![1])
    for (const theme of [':root', ":root[data-theme='dark']"]) {
      const accent = mix(rgb(base['--b26-ochre']), token(theme, '--ink'), 0.55)
      expect(contrast(accent, token(theme, '--paper-card')), theme).toBeGreaterThanOrEqual(4.5)
    }
  })

  it('places the name clear of the seal, like the Season 5 plaque', () => {
    expect(declared('.room-edition .player-seat.is-black-2026-frame .seat-player-name')['margin-right']).toBe('9px')
    const narrow = rules.find((rule) => rule.media?.includes('max-width:700px'))
    expect(narrow?.selector).toBe('.room-edition .player-seat.is-black-2026-frame .seat-player-name')
    expect(declared('.multiplayer-medal-grid.is-compact .multiplayer-medal.is-black-2026-frame .multiplayer-medal-icon')['margin-bottom']).toBe('5.5px')
  })
})

// A frame on its three surfaces: a lobby seat (with the classes Multiplayer.tsx gives it), a gallery
// card and a player frame (the real components).
function frameSurfaces(member: boolean): Record<'seat' | 'card' | 'frame', Element> {
  const seatClass = `player-seat confirmed ${member ? 'is-member' : ''} ${playerFrameClasses(KEY, { isMember: member })} has-equipped-medal-frame`
  return {
    seat: render(<div className={seatClass} />).container.firstElementChild!,
    card: render(<MultiplayerMedalGallery medals={[award()]} isMember={member} />).container.querySelector('.multiplayer-medal:not(.is-member-frame-option)')!,
    frame: render(<PlayerFrame frameKey={KEY} isMember={member}><span>CR</span></PlayerFrame>).container.querySelector('.player-actions-profile-frame')!,
  }
}

describe('Black 26 frame motion, in the cascade of the whole stylesheet', () => {
  it('moves members only through the sheen and the neon, never the background layers', () => {
    const member = frameSurfaces(true)
    for (const [surface, element] of Object.entries(member)) {
      expect(animationOf(allRules, element), surface).toBe('none')
    }
    for (const surface of ['seat', 'card'] as const) {
      expect(animationOf(allRules, member[surface], { pseudo: 'before' }), `${surface}::before`).toBe('black-2026-sheen 7s ease-in-out infinite')
      expect(animationOf(allRules, member[surface], { pseudo: 'after' }), `${surface}::after`).toBe('black-2026-neon 3.6s ease-in-out infinite')
    }
    expect(animationOf(allRules, member.frame, { pseudo: 'before' }), 'frame::before').toBe('black-2026-neon 3.6s ease-in-out infinite')
  })

  it('stops under reduced motion', () => {
    for (const [surface, element] of Object.entries(frameSurfaces(true))) {
      expect(animationOf(allRules, element, { reduced: true }), surface).toBe('none')
      for (const pseudo of ['before', 'after'] as const) {
        expect(animationOf(allRules, element, { reduced: true, pseudo }), `${surface}::${pseudo}`).toBe('none')
      }
    }
  })

  it('keeps the free frame still', () => {
    for (const [surface, element] of Object.entries(frameSurfaces(false))) {
      for (const reduced of [false, true]) {
        expect(animationOf(allRules, element, { reduced }), surface).toBe('none')
        for (const pseudo of ['before', 'after'] as const) {
          expect(animationOf(allRules, element, { reduced, pseudo }), `${surface}::${pseudo}`).toBe('none')
        }
      }
    }
  })
})

describe('Black 26 frame for free owners and around a club crest, in the cascade', () => {
  it('sets the paper in a deep black band edged in gold: no season frame has a black border', () => {
    const free = rules.filter((rule) => rule.media === null && selectorsOf(rule.selector)
      .includes('.multiplayer-medal:not(.is-member-tuned).is-art-frame.is-black-2026-frame'))
    expect(free).toHaveLength(1)
    const body = Object.fromEntries(declarations(free[0].body).map(({ property, value }) => [property, value]))
    expect(selectorsOf(body['background-image'])).toEqual([
      'linear-gradient(var(--paper-card),var(--paper-card))', 'linear-gradient(var(--b26-black),var(--b26-black))',
    ])
    expect(body['box-shadow']).toMatch(/^0 0 0 2px var\(--b26-black\),0 0 0 3px var\(--b26-gold\),inset 0 0 0 1px var\(--b26-gold\)/)
    // The seat, the gallery card and the player frame of a free owner all end up with it.
    for (const [surface, element] of Object.entries(frameSurfaces(false))) {
      const winner = cascade(allRules, element, ['background-image', 'background'])
      expect(winner?.value, surface).toBe(body['background-image'])
    }
    // A free ranking avatar keeps the size of its neighbours: the gold edges only, no wider band.
    expect(declared('.ranking-avatar.player-actions-profile-frame.has-equipped-frame:not(.is-member-tuned).is-art-frame.is-black-2026-frame')['box-shadow'])
      .toBe('0 0 0 1px var(--b26-gold),inset 0 0 0 1px var(--b26-gold)')
  })

  it('hides the 26 disc behind a club crest, where the BLACK 26 plaque marks the frame, and keeps it elsewhere', () => {
    const identity = render(
      <ClubProfileIdentity identity={DEFAULT_CLUB_IDENTITY} displayName="Craque 10" slug="craque-10" frameKey={KEY} isMember isPatron={false} />,
    ).container.querySelector('.club-public-identity .player-actions-frame-medal')!
    expect(cascade(allRules, identity, ['display'])?.value).toBe('none')
    const frame = render(<PlayerFrame frameKey={KEY} isMember><span>CR</span></PlayerFrame>)
      .container.querySelector('.player-actions-frame-medal')!
    expect(cascade(allRules, frame, ['display'])?.value).toBe('grid')
  })
})
