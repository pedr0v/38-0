// @vitest-environment jsdom
import './dom-setup'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { cleanup, render } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import { MultiplayerMedalGallery } from '../src/components/MultiplayerMedalGallery'
import { PlayerFrame } from '../src/components/PlayerFrame'
import { playerFrameClasses } from '../src/components/playerFrameClasses'
import { setLang } from '../src/i18n'
import {
  multiplayerFrameClass,
  multiplayerMedalIcon,
  multiplayerMedalLabel,
  multiplayerSeriesSeasonArtClass,
  type MultiplayerMedalAward,
} from '../src/multiplayerMedals'
import { cascade as cascadeOf, type CascadeOptions } from './css-cascade'
import { deltaE76 } from './css-computed'
import { type CssRule, declarations, declared, keyframeSteps, parseRules, selectorsOf } from './css-rules'

afterEach(() => {
  cleanup()
  setLang('pt')
})

// The tiers that 0157 grants in each série: Série D has no relegation, and the G zone grows.
const ZONE = { a: 'g4', b: 'g4', c: 'g6', d: 'g8' } as const
const SERIES = ['a', 'b', 'c', 'd'] as const
const seriesKeys = (season: number) => SERIES.flatMap((letter) => ['champion', 'runner_up', ZONE[letter], 'participant', 'relegated']
  .filter((tier) => !(letter === 'd' && tier === 'relegated'))
  .map((tier) => `series_s${season}_${letter}_${tier}`))
const cutClass = (tier: string) => /^g\d$/.test(tier) ? 'zone' : tier.replace('_', '-')
const baseClass = (key: string) => {
  const [, , letter, ...tier] = key.split('_')
  return `is-art-frame is-series-frame is-series-${letter}-frame is-series-${cutClass(tier.join('_'))}-frame`
}

describe('Season 5 division frames', () => {
  it('covers the 19 frames that the Season 5 release granted', () => {
    expect(seriesKeys(5)).toHaveLength(19)
    expect(seriesKeys(5)).not.toContain('series_s5_d_relegated')
  })

  it('keeps each award key and adds the Season 5 art on top of the metal and the cut', () => {
    for (const key of seriesKeys(5)) {
      expect(multiplayerFrameClass(key)).toBe(`${baseClass(key)} is-series-s5-frame`)
    }
    expect(multiplayerFrameClass('series_s5_a_champion')).toBe('is-art-frame is-series-frame is-series-a-frame is-series-champion-frame is-series-s5-frame')
    expect(multiplayerFrameClass('series_s5_d_g8')).toBe('is-art-frame is-series-frame is-series-d-frame is-series-zone-frame is-series-s5-frame')
  })

  it('leaves every Season 4 frame with the Season 4 classes', () => {
    for (const key of seriesKeys(4)) {
      expect(multiplayerFrameClass(key)).toBe(baseClass(key))
      expect(multiplayerFrameClass(key)).not.toMatch(/is-series-s\d+-frame/)
    }
    expect(multiplayerFrameClass('series_s4_a_champion')).toBe('is-art-frame is-series-frame is-series-a-frame is-series-champion-frame')
  })

  it('gives the Season 5 art only to Season 5: a season without art keeps the base frame', () => {
    expect(multiplayerSeriesSeasonArtClass(5)).toBe('is-series-s5-frame')
    for (const season of [1, 3, 4, 7, 12]) expect(multiplayerSeriesSeasonArtClass(season)).toBeNull()
    expect(multiplayerFrameClass('series_s7_a_champion')).toBe(baseClass('series_s7_a_champion'))
    // Season 6 has its own art (tests/series-s6-frames.test.tsx), not the Season 5 one.
    expect(multiplayerFrameClass('series_s6_a_champion')).not.toContain('is-series-s5-frame')
  })

  it('keeps the Season 5 names and seals', () => {
    expect(multiplayerMedalLabel('series_s5_a_champion')).toBe('Campeão · Série A · Temporada 5')
    expect(multiplayerMedalLabel('series_s5_c_relegated')).toBe('Rebaixado · Série C · Temporada 5')
    expect(multiplayerMedalIcon('series_s5_a_champion')).toBe('♛')
    expect(multiplayerMedalIcon('series_s5_d_g8')).toBe('G8')
  })

  it('reaches the seats with the member motion only for members and Patrons', () => {
    expect(playerFrameClasses('series_s5_a_champion', { isMember: true })).toContain('is-series-s5-frame')
    expect(playerFrameClasses('series_s5_a_champion', { isMember: true })).toContain('is-member-tuned')
    expect(playerFrameClasses('series_s5_a_champion', { isMember: false, isPatron: true })).toContain('is-member-tuned')
    expect(playerFrameClasses('series_s5_a_champion', { isMember: false })).not.toContain('is-member-tuned')
    expect(playerFrameClasses('series_s4_a_champion', { isMember: true })).not.toContain('is-series-s5-frame')
  })

  it('renders the Season 5 card and the player frame with the new art, and Season 4 with the old one', () => {
    const award = (id: string, medalKey: string, equipped = false): MultiplayerMedalAward => ({
      id, medalKey, seasonKey: medalKey.includes('_s5_') ? 'series-season-5' : 'series-season-4', finalRank: 1, awardedAt: '2026-11-09T04:00:00Z', equipped,
    })
    const view = render(<MultiplayerMedalGallery medals={[award('s5', 'series_s5_a_champion', true), award('s4', 'series_s4_a_champion')]} isMember />)
    const [s5Card, s4Card] = Array.from(view.container.querySelectorAll('.multiplayer-medal:not(.is-member-frame-option)'))
    expect(s5Card.className).toContain('is-series-s5-frame')
    expect(s5Card.className).toContain('is-series-a-frame is-series-champion-frame')
    expect(s5Card.textContent).toContain('Campeão · Série A · Temporada 5')
    expect(s4Card.className).toContain('is-series-a-frame is-series-champion-frame')
    expect(s4Card.className).not.toContain('is-series-s5-frame')
    view.unmount()

    const frames = render(<>
      <PlayerFrame frameKey="series_s5_b_runner_up" isMember><span>CR</span></PlayerFrame>
      <PlayerFrame frameKey="series_s4_b_runner_up" isMember><span>CR</span></PlayerFrame>
    </>)
    const [s5Frame, s4Frame] = Array.from(frames.container.querySelectorAll('.player-actions-profile-frame'))
    expect(s5Frame.className).toContain('is-series-s5-frame')
    expect(s5Frame.className).toContain('is-member-tuned')
    expect(s4Frame.className).not.toContain('is-series-s5-frame')
  })
})

// The Season 5 CSS lives in one block of index.css, between its opening and closing comments.
const css = readFileSync(resolve(__dirname, '../src/index.css'), 'utf8')
const S5_START = '/* Division frames · Season 5 art'
const S5_END = '/* End of the Season 5 division-frame art. */'
const s5Block = css.slice(css.indexOf(S5_START), css.indexOf(S5_END))

describe('Season 5 frame CSS', () => {
  const rules = parseRules(s5Block)

  it('keeps every Season 5 rule in one block that names the Season 5 class', () => {
    expect(css.indexOf(S5_START)).toBeGreaterThan(0)
    expect(css.indexOf(S5_END)).toBeGreaterThan(css.indexOf(S5_START))
    expect(rules.length).toBeGreaterThan(20)
    for (const rule of rules.filter((r) => !r.keyframes)) {
      for (const selector of selectorsOf(rule.selector)) expect(selector).toContain('.is-series-s5-frame')
    }
    // No Season 5 rule elsewhere, so the Season 4 rules stay the only ones outside the block.
    const outside = css.slice(0, css.indexOf(S5_START)) + css.slice(css.indexOf(S5_END))
    expect(outside).not.toContain('is-series-s5-frame')
  })

  it('moves the glint and the glow only with transform and opacity, and the frame with the tier keyframes', () => {
    const keyframes = rules.filter((rule) => rule.keyframes)
    expect(keyframes.map((rule) => rule.selector).sort()).toEqual([
      '@keyframes series-s5-glint', '@keyframes series-s5-glow', '@keyframes series-s5-rays-turn', '@keyframes series-s5-stripe-drift', '@keyframes series-s5-tuned', '@keyframes series-s5-zone-drift',
    ])
    for (const rule of keyframes.filter((r) => /series-s5-(glint|glow)$/.test(r.selector))) {
      for (const step of Object.values(keyframeSteps(rule))) {
        for (const property of Object.keys(step)) expect(['transform', 'opacity', 'animation-timing-function']).toContain(property)
      }
    }
    const animations = rules.filter((rule) => !rule.keyframes).flatMap((rule) => declarations(rule.body)
      .filter((declaration) => declaration.property === 'animation' && declaration.value !== 'none')
      .flatMap(({ value }) => selectorsOf(rule.selector).map((selector) => ({ selector, value }))))
    expect(animations.length).toBeGreaterThan(0)
    for (const { selector, value } of animations) {
      // The pseudo-elements play the glint and the glow; the frame plays the tier motion.
      if (selector.includes('::')) expect(value, selector).toMatch(/^series-s5-(glint|glow) /)
      else for (const one of selectorsOf(value)) expect(one, selector).toMatch(/^(series-s5-(tuned|zone-drift|stripe-drift|rays-turn)|series-rays-turn-back) /)
    }
  })

  it('stops every Season 5 animation under reduced motion', () => {
    const animated = rules.filter((rule) => rule.media === null && !rule.keyframes
      && declarations(rule.body).some((declaration) => declaration.property === 'animation' && declaration.value !== 'none'))
      .flatMap((rule) => selectorsOf(rule.selector))
    const reduced = rules.filter((rule) => rule.media?.includes('prefers-reduced-motion:reduce')
      && declarations(rule.body).some((declaration) => declaration.property === 'animation' && declaration.value === 'none'))
      .flatMap((rule) => selectorsOf(rule.selector))
    expect(animated.length).toBeGreaterThan(0)
    // The same selectors, so the reduced-motion rule always wins.
    for (const selector of animated) expect(reduced).toContain(selector)
  })

  it('marks the season with a T5 plaque, S5 in English', () => {
    const plaque = rules.find((rule) => declarations(rule.body).some((declaration) => declaration.property === 'content' && declaration.value === '"T5" / ""'))
    expect(plaque).toBeDefined()
    expect(selectorsOf(plaque!.selector)).toEqual([
      '.player-seat.is-series-s5-frame .player-seat-frame-icon::after',
      '.multiplayer-medal.is-series-s5-frame .multiplayer-medal-icon::after',
      '.player-actions-profile-frame.has-equipped-frame.is-series-s5-frame::after',
    ])
    const english = rules.find((rule) => rule.selector.startsWith(':lang(en)'))
    expect(declarations(english!.body)).toContainEqual({ property: 'content', value: '"S5" / ""' })
  })

  // The declarations of the rules that name a selector, alone or in a list, in source order: the
  // cascade of an equal selector. A media query adds its own rules to the top-level ones.
  const sameSelector = (source: CssRule[], selector: string, media: string | null = null) => source
    .filter((rule) => !rule.keyframes && (rule.media === null || (media !== null && rule.media.replace(/\s+/g, '') === media)))
    .filter((rule) => selectorsOf(rule.selector).includes(selector))
    .flatMap((rule) => declarations(rule.body))
  const valueOf = (source: CssRule[], selector: string, property: string, media: string | null = null) =>
    sameSelector(source, selector, media).filter((declaration) => declaration.property === property).at(-1)?.value
  // The right side of a padding or margin, from its shorthand or its longhand, whichever is last.
  const rightOf = (list: { property: string; value: string }[], box: 'padding' | 'margin') => list.reduce((right, { property, value }) => {
    if (property === `${box}-right`) return parseFloat(value)
    if (property !== box) return right
    const sides = value.split(/\s+/).map(parseFloat)
    return sides[1] ?? sides[0]
  }, 0)

  it('keeps the plaque of a compact card a whole row gap away from the button, the label and the card edge', () => {
    // The card plaque: the T5 plaque rule, then the card size (same selector, later).
    const card = '.multiplayer-medal.is-series-s5-frame .multiplayer-medal-icon::after'
    const font = /(\d+(?:\.\d+)?)px\/(\d+(?:\.\d+)?)\s/.exec(valueOf(rules, card, 'font')!)!
    const fontSize = parseFloat(valueOf(rules, card, 'font-size') ?? font[1])
    const [top, , bottom] = valueOf(rules, card, 'padding')!.split(/\s+/).map(parseFloat)
    const border = parseFloat(valueOf(rules, card, 'border')!)
    const height = fontSize * Number(font[2]) + top + bottom + 2 * border
    // translate(-50%,-50%) from top:100%: half of the plaque hangs below the seal's padding edge, and
    // the seal's own border (the card seal keeps the 2px of every medal seal) takes part of it.
    const lift = Number(/translate\(-50%,\s*-(\d+)%\)/.exec(valueOf(rules, card, 'transform')!)![1]) / 100
    const all = parseRules(css)
    const sealBorder = parseFloat(valueOf(all, '.multiplayer-medal-icon', 'border')!)
    const below = height * (1 - lift) - sealBorder
    expect(below).toBeCloseTo(5.5)
    // The seal keeps that room under it, and the next row of the card starts a row gap below.
    const margin = parseFloat(valueOf(rules, '.multiplayer-medal-grid.is-compact .multiplayer-medal.is-series-s5-frame .multiplayer-medal-icon', 'margin-bottom') ?? '0')
    const rowGap = parseFloat(valueOf(all, '.multiplayer-medal-grid.is-compact .multiplayer-medal', 'gap')!)
    expect(margin).toBeGreaterThanOrEqual(below)
    expect(margin + rowGap - below).toBeGreaterThanOrEqual(4)
  })

  it('stops the name of a Season 5 seat 4px before the seal and its plaque, at every room width', () => {
    // The seal sits in the top right corner of a seat: its left edge is this far from the padding edge.
    const all = parseRules(css)
    const reach = parseFloat(valueOf(all, '.player-seat-frame-icon', 'right')!) + parseFloat(valueOf(all, '.player-seat-frame-icon', 'width')!)
    // A room seat sets its own right padding (it wins over the 38px of a framed seat), once more for
    // each media query that resizes it.
    const editorial = parseRules(readFileSync(resolve(__dirname, '../src/screens/GameEditorial.css'), 'utf8'))
    const seat = '.room-edition .player-seat'
    const medias = [null, ...new Set(editorial.filter((rule) => rule.media && selectorsOf(rule.selector).includes(seat)
      && declarations(rule.body).some((d) => d.property === 'padding' || d.property === 'padding-right')).map((rule) => rule.media!.replace(/\s+/g, '')))]
    expect(medias).toContain('@media(max-width:700px)')
    for (const media of medias) {
      const padding = rightOf(sameSelector(editorial, seat, media), 'padding')
      const margin = rightOf(sameSelector(rules, '.room-edition .player-seat.is-series-s5-frame .seat-player-name', media), 'margin')
      expect(padding + margin, media ?? 'wide').toBeGreaterThanOrEqual(reach + 4)
    }
  })

  it('gives each tier its Season 5 cut and keeps the green and red seals', () => {
    for (const cut of ['champion', 'runner-up', 'zone', 'participant', 'relegated']) {
      const rule = rules.find((r) => r.selector === `:is(.player-seat,.player-actions-profile-frame,.multiplayer-medal).is-series-s5-frame.is-series-${cut}-frame`)
      expect(rule, cut).toBeDefined()
      expect(declarations(rule!.body).map((declaration) => declaration.property)).toContain('--art-paint')
    }
    expect(s5Block).toContain('.is-series-s5-frame.is-series-zone-frame .player-seat-frame-icon')
    expect(s5Block).toContain('.is-series-s5-frame.is-series-relegated-frame .player-seat-frame-icon')
  })

  // On the navy enamel only the border, the seal, the cut and the light show the série, and they
  // all paint with these metal tokens. The Season 4 A and C metals (pale cyan, bluish silver) read
  // as the same near-white there, so Season 5 gives every série its own metal.
  const metal = (letter: string) => {
    const rule = rules.find((r) => r.media === null && r.selector === `:is(.player-seat,.player-actions-profile-frame,.multiplayer-medal).is-series-s5-frame.is-series-${letter}-frame`)
    expect(rule, `Série ${letter.toUpperCase()}`).toBeDefined()
    return Object.fromEntries(declarations(rule!.body).map(({ property, value }) => [property, value]))
  }
  const METAL_TOKENS = ['--div-1', '--div-2', '--div-3', '--div-deep', '--div-ink', '--div-fire']

  it('gives every série its own Season 5 metal', () => {
    for (const letter of SERIES) {
      const tokens = metal(letter)
      for (const token of METAL_TOKENS) expect(tokens[token], `${letter} ${token}`).toMatch(/^#[0-9a-f]{6}$/)
    }
  })

  it('keeps the two cool metals (A diamond, C silver) at least as far apart as the two warm ones (B gold, D copper)', () => {
    const [a, b, c, d] = SERIES.map(metal)
    for (const token of ['--div-1', '--div-2', '--div-deep', '--div-fire']) {
      expect(deltaE76(a[token], c[token]), token).toBeGreaterThanOrEqual(deltaE76(b[token], d[token]))
    }
    // The border and seal metal: twice the Season 4 distance between A (#93cfe6) and C (#b3bfca).
    expect(deltaE76(a['--div-2'], c['--div-2'])).toBeGreaterThan(2 * deltaE76('#93cfe6', '#b3bfca'))
  })

  it('rims the G and relegation seals with the série metal, inside the seal', () => {
    const rims = rules.filter((rule) => rule.media === null)
      .flatMap((rule) => declarations(rule.body)
        .filter(({ property, value }) => property === 'box-shadow' && value.includes('var(--div-2)'))
        .flatMap(({ value }) => selectorsOf(rule.selector).map((selector) => ({ selector, value }))))
    expect(rims.map((rim) => rim.selector)).toEqual(expect.arrayContaining([
      ':is(.player-seat,.player-actions-profile-frame).is-series-s5-frame:is(.is-series-zone-frame,.is-series-relegated-frame) .player-seat-frame-icon',
      '.multiplayer-medal.is-art-frame.is-series-frame.is-series-s5-frame:is(.is-series-zone-frame,.is-series-relegated-frame) .multiplayer-medal-icon',
    ]))
    // An inset rim keeps the seal's footprint, so it covers nothing that the seal did not cover.
    for (const rim of rims.filter((r) => r.selector.includes('frame-icon') || r.selector.includes('medal-icon'))) expect(rim.value).toMatch(/^inset /)
  })

  it('lights every tier with its metal or its zone colour, the relegation too', () => {
    for (const rule of rules.filter((r) => r.media === null && !r.keyframes)) {
      for (const { property, value } of declarations(rule.body)) {
        if (property === '--s5-light') expect(value, rule.selector).not.toBe('linear-gradient(transparent,transparent)')
      }
    }
  })
})

// The cascade of the whole index.css for one element (tests/css-cascade.ts).
const allRules = parseRules(css)
const cascade = (element: Element, properties: string[], options: CascadeOptions = {}) => cascadeOf(allRules, element, properties, options)

const animationOf = (element: Element, options: { reduced?: boolean; pseudo?: 'before' | 'after' } = {}) => cascade(element, ['animation'], options)?.value ?? 'none'

// A frame on its three surfaces: a lobby seat (with the classes Multiplayer.tsx gives it), a gallery
// card and a player frame (the real components).
function frameSurfaces(key: string, member: boolean): Record<'seat' | 'card' | 'frame', Element> {
  const seatClass = `player-seat confirmed ${member ? 'is-member' : ''} ${playerFrameClasses(key, { isMember: member })} has-equipped-medal-frame`
  const award: MultiplayerMedalAward = { id: key, medalKey: key, seasonKey: `series-season-${key.split('_')[1].slice(1)}`, finalRank: 1, awardedAt: '2026-11-09T04:00:00Z', equipped: false }
  return {
    seat: render(<div className={seatClass} />).container.firstElementChild!,
    card: render(<MultiplayerMedalGallery medals={[award]} isMember={member} />).container.querySelector('.multiplayer-medal:not(.is-member-frame-option)')!,
    frame: render(<PlayerFrame frameKey={key} isMember={member}><span>CR</span></PlayerFrame>).container.querySelector('.player-actions-profile-frame')!,
  }
}

describe('Season 5 frame motion', () => {
  // The motion of each Season 4 tier on a member frame. The Série A champion is the top frame: its
  // rays turn fastest. The champion's rays turn a whole revolution per cycle (see the ray test below).
  const SEASON_4_MOTION: Record<string, string> = {
    champion: 'multiplayer-medal-tuned 7s ease-in-out infinite,series-rays-turn 127.06s linear infinite',
    'a-champion': 'multiplayer-medal-tuned 5s ease-in-out infinite,series-rays-turn 52.94s linear infinite',
    'runner-up': 'multiplayer-medal-tuned 5s ease-in-out infinite,series-rays-turn-back 10s linear infinite',
    zone: 'series-zone-drift 16s linear infinite',
    participant: 'multiplayer-medal-tuned 7s ease-in-out infinite',
    relegated: 'series-stripe-drift 5s linear infinite',
  }
  const season4Motion = (key: string) => {
    const tier = cutClass(key.split('_').slice(3).join('_'))
    return SEASON_4_MOTION[key.split('_')[2] === 'a' && tier === 'champion' ? 'a-champion' : tier]
  }
  // Season 5 plays the same motion. The shimmer and the drifts move background layers, so they have
  // Season 5 keyframes for the five-layer stack. The rays turn a registered property at the Season 4
  // speed, by a turn that closes their loop (see the ray test below).
  const SEASON_5_KEYFRAMES: Record<string, string> = {
    'multiplayer-medal-tuned': 'series-s5-tuned',
    'series-zone-drift': 'series-s5-zone-drift',
    'series-stripe-drift': 'series-s5-stripe-drift',
  }
  const MEMBER = ':is(.player-seat,.player-actions-profile-frame,.multiplayer-medal).is-member-tuned.is-art-frame.is-series-frame.is-series-s5-frame'
  const ruleOf = (selector: string) => {
    const found = allRules.filter((rule) => rule.media === null && rule.selector === selector)
    expect(found, selector).toHaveLength(1)
    return declared(found[0])
  }
  const keyframesOf = (name: string) => {
    const found = allRules.filter((rule) => rule.selector === `@keyframes ${name}`)
    expect(found, name).toHaveLength(1)
    return keyframeSteps(found[0])
  }
  const cutOf = (tier: string) => ruleOf(`:is(.player-seat,.player-actions-profile-frame,.multiplayer-medal).is-series-s5-frame.is-series-${tier}-frame`)
  // Each animation of a list: its keyframes, its duration and the rest (timing, iterations).
  const animationParts = (animation: string) => selectorsOf(animation).map((one) => {
    const [name, duration, ...rest] = one.split(' ')
    return { name, seconds: parseFloat(duration), rest: rest.join(' ') }
  })
  // How far one cycle of a keyframes rule turns the rays (deg), or null when it does not turn them.
  const rayTurnOf = (name: string) => {
    const turn = keyframesOf(name).to?.['--series-ray-turn']
    return turn === undefined ? null : parseFloat(turn)
  }
  // A motion as the eye sees it: a background animation by its Season 5 keyframes and its duration,
  // a ray turn by its speed, so a longer cycle that turns further at the same speed is the same
  // motion.
  const seen = (animation: string) => animationParts(animation).map(({ name, seconds, rest }) => {
    const turn = rayTurnOf(name)
    return turn === null ? `${SEASON_5_KEYFRAMES[name] ?? name} ${seconds}s ${rest}` : `rays ${(turn / seconds).toFixed(3)}deg/s ${rest}`
  })

  it('plays the Season 4 motion of every tier on the Season 5 member frames, at the Season 4 speeds, under the glint and the glow', () => {
    for (const key of seriesKeys(5)) {
      const tier = cutClass(key.split('_').slice(3).join('_'))
      const season4 = frameSurfaces(key.replace('_s5_', '_s4_'), true)
      const season5 = frameSurfaces(key, true)
      for (const surface of ['seat', 'card', 'frame'] as const) {
        expect(animationOf(season4[surface]), `${key} Season 4 ${surface}`).toBe(season4Motion(key))
        expect(seen(animationOf(season5[surface])), `${key} ${surface}`).toEqual(seen(season4Motion(key)))
      }
      // The glint crosses the champion, the runner-up and the participant; the glow breathes on
      // every tier, inside a seat or a card and around a player frame.
      for (const surface of ['seat', 'card'] as const) {
        expect(animationOf(season5[surface], { pseudo: 'before' }), `${key} ${surface}::before`)
          .toBe(['zone', 'relegated'].includes(tier) ? 'none' : 'series-s5-glint var(--s5-glint-time) linear infinite')
        expect(animationOf(season5[surface], { pseudo: 'after' }), `${key} ${surface}::after`).toBe('series-s5-glow var(--s5-glow-time) ease-in-out infinite')
      }
      expect(animationOf(season5.frame, { pseudo: 'before' }), `${key} frame::before`).toBe('series-s5-glow var(--s5-glow-time) ease-in-out infinite')
    }
  })

  it('stops every frame and its glint and glow under reduced motion, on the still Season 5 art', () => {
    for (const key of [...seriesKeys(5), ...seriesKeys(4)]) {
      for (const [surface, element] of Object.entries(frameSurfaces(key, true))) {
        expect(animationOf(element, { reduced: true }), `${key} ${surface}`).toBe('none')
        for (const pseudo of ['before', 'after'] as const) expect(animationOf(element, { reduced: true, pseudo }), `${key} ${surface}::${pseudo}`).toBe('none')
        if (!key.includes('_s5_')) continue
        // Every layer at the frame size, as in the still art: the whole border metal, the cut at rest.
        expect(cascade(element, ['background-size', 'background'], { reduced: true }), `${key} ${surface}`).toMatchObject({ property: 'background-size', value: '100% 100%' })
        expect(cascade(element, ['background-repeat', 'background'], { reduced: true }), `${key} ${surface}`).toMatchObject({ property: 'background-repeat', value: 'no-repeat' })
      }
    }
  })

  it('keeps the free frames still', () => {
    for (const key of seriesKeys(5)) {
      for (const [surface, element] of Object.entries(frameSurfaces(key, false))) {
        for (const reduced of [false, true]) {
          expect(animationOf(element, { reduced }), `${key} ${surface}`).toBe('none')
          for (const pseudo of ['before', 'after'] as const) expect(animationOf(element, { reduced, pseudo }), `${key} ${surface}::${pseudo}`).toBe('none')
        }
      }
    }
  })

  it('moves the Season 5 layers that stand for the Season 4 ones: the cut as the fill, the border as the border', () => {
    const layers = selectorsOf(ruleOf(MEMBER)['background-image'])
    expect(layers).toEqual(['var(--s5-shade)', 'var(--s5-cut)', 'var(--s5-light)', 'var(--s5-enamel)', 'var(--art-paint)'])
    for (const [season4, season5] of Object.entries(SEASON_5_KEYFRAMES)) {
      const steps4 = keyframesOf(season4)
      const steps5 = keyframesOf(season5)
      expect(Object.keys(steps5), season5).toEqual(Object.keys(steps4))
      for (const [step, { 'background-position': position4, ...rest4 }] of Object.entries(steps4)) {
        const { 'background-position': position5, ...rest5 } = steps5[step]
        expect(rest5, `${season5} ${step}`).toEqual(rest4)
        if (position4 === undefined) {
          expect(position5, `${season5} ${step}`).toBeUndefined()
          continue
        }
        const [fill, border] = selectorsOf(position4)
        expect(selectorsOf(position5), `${season5} ${step}`).toEqual(layers.map((layer) => layer === 'var(--s5-cut)' ? fill : layer === 'var(--art-paint)' ? border : '0 0'))
      }
    }
  })

  // A ray cut: the repeating conic gradient that --series-ray-turn turns round the middle of the
  // right edge. Its colour at an angle (deg, clockwise from the top) once the rays have turned by
  // `turn`: a repeating conic gradient lays its stops from its start angle round to one full turn,
  // so when the period does not divide 360deg the last period ends short at the start angle,
  // against the first ray, which looks wider there (17deg: 360 = 21 x 17 + 3, so the first ray
  // gets 3deg more).
  const RAY_CUT = /^repeating-conic-gradient\(from calc\((-?[\d.]+)deg \+ var\(--series-ray-turn\)\) at 100% 50%,(.*)\)$/
  const rayCut = (cut: string) => {
    const [, start, list] = RAY_CUT.exec(cut)!
    const stops = selectorsOf(list).map((stop) => {
      const [, colour, from, to] = /^(.*) (-?[\d.]+)deg (-?[\d.]+)deg$/.exec(stop)!
      return { colour, from: Number(from), to: Number(to) }
    })
    const [first, period] = [stops[0].from, stops.at(-1)!.to - stops[0].from]
    return {
      start: Number(start),
      period,
      colour: (turn: number, angle: number) => {
        const fromStart = (((angle - Number(start) - turn) % 360) + 360) % 360
        const inPeriod = (((fromStart - first) % period) + period) % period + first
        return stops.find(({ from, to }) => inPeriod >= from && inPeriod < to)!.colour
      },
    }
  }
  // The ray cut that a frame paints: the background layer whose custom property holds a ray cut
  // (--art-fill on Season 4, --s5-cut on Season 5).
  const paintedRayCuts = (element: Element) => selectorsOf(cascade(element, ['background-image', 'background'])?.value ?? '').flatMap((layer) => {
    const name = /^var\((--[\w-]+)\)$/.exec(layer)?.[1]
    const value = name ? cascade(element, [name])?.value : undefined
    return value !== undefined && RAY_CUT.test(value) ? [value] : []
  })
  // The Season 4 ray speed, which Season 5 keeps: one period every 6 s, every 2.5 s on the Série A
  // champion, and one period back every 10 s on the runner-up.
  const secondsPerRayPeriod = (key: string) => key.endsWith('_runner_up') ? -10 : key.split('_')[2] === 'a' ? 2.5 : 6

  it('turns the rays so that every loop joins: after one cycle the frame shows the rays it started with, at the Season 4 speed', () => {
    // The rays shine from the middle of the right edge, so the frame shows the half turn on its left,
    // from 180deg (down) through 270deg (left) to 360deg (up).
    const shown = Array.from({ length: 1800 }, (_, i) => 180 + (i + 0.5) / 10)
    for (const key of [...seriesKeys(4), ...seriesKeys(5)].filter((k) => /_(champion|runner_up)$/.test(k))) {
      for (const [surface, element] of Object.entries(frameSurfaces(key, true))) {
        const cuts = paintedRayCuts(element)
        expect(cuts, `${key} ${surface}`).toHaveLength(1)
        const rays = rayCut(cuts[0])
        // At rest the rays start at -90deg, as in the still art.
        expect(rays.start, `${key} ${surface}`).toBe(-90)
        const turns = animationParts(animationOf(element)).flatMap(({ name, seconds }) => {
          const turn = rayTurnOf(name)
          return turn === null ? [] : [{ turn, seconds }]
        })
        expect(turns, `${key} ${surface}`).toHaveLength(1)
        const [{ turn, seconds }] = turns
        const jumps = shown.filter((angle) => rays.colour(turn, angle) !== rays.colour(0, angle))
        expect(jumps.length ? `${jumps.length} of ${shown.length} angles jump, from ${jumps[0]}deg to ${jumps.at(-1)}deg` : 'no jump', `${key} ${surface}`).toBe('no jump')
        expect(turn / seconds, `${key} ${surface}: deg/s`).toBeCloseTo(rays.period / secondsPerRayPeriod(key), 3)
      }
    }
  })

  it('drifts the stripes by whole periods, so every loop joins', () => {
    // Border stripes at 135deg repeat every period x √2 along x. A drift moves whole periods, on a
    // border image one drift wider than the frame, so its edge never shows.
    for (const tier of ['zone', 'relegated']) {
      const motion = ruleOf(`${MEMBER}.is-series-${tier}-frame`)
      const paint = cutOf(tier)['--art-paint']
      expect(paint, tier).toMatch(/^repeating-linear-gradient\(135deg,/)
      const periods = parseFloat(motion['--series-stripe-period']) / (Number(/ (\d+)px\)$/.exec(paint)![1]) * Math.SQRT2)
      expect(Math.abs(periods - Math.round(periods)), tier).toBeLessThan(1e-3)
      expect(selectorsOf(motion['background-size']).at(-1), tier).toBe('calc(100% + var(--series-stripe-period)) 100%')
    }
    // The G stripes of the cut: a tile joins on both axes, and the climb is whole tiles.
    const [, angle, stripe] = /^repeating-linear-gradient\(([\d.]+)deg,.* (\d+)px\)$/.exec(cutOf('zone')['--s5-cut'])!
    const [width, height] = selectorsOf(ruleOf(`${MEMBER}.is-series-zone-frame`)['background-size'])[1].split(' ').map(parseFloat)
    const radians = Number(angle) * Math.PI / 180
    for (const along of [width * Math.sin(radians), height * Math.cos(radians)]) {
      expect(Math.abs(along / Number(stripe) - Math.round(along / Number(stripe)))).toBeLessThan(1e-3)
    }
    const climb = -parseFloat(selectorsOf(keyframesOf('series-s5-zone-drift').to['background-position'])[1].split(' ')[1])
    expect(climb % height).toBe(0)
  })
})
