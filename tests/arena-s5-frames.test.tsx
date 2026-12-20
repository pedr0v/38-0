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
  multiplayerArenaSeasonArtClass,
  multiplayerFrameClass,
  multiplayerMedalIcon,
  multiplayerMedalLabel,
  type MultiplayerMedalAward,
} from '../src/multiplayerMedals'
import { type CssRule, declarations, parseRules, selectorsOf, splitTopLevel } from './css-rules'

afterEach(() => {
  cleanup()
  setLang('pt')
})

// The six tiers that the cumulative Arena ranking grants every season (arena_season_s<N>_<tier>).
const TIERS = ['champion', 'runner_up', 'third_place', 'fourth_place', 'fifth_place', 'top_10'] as const
const arenaKey = (season: number, tier: string) => `arena_season_s${season}_${tier}`
// The classes of an Arena season frame without its own art: the tier and the palette of the season,
// which repeats every four seasons.
const baseClass = (season: number, tier: string) =>
  `is-arena-season-frame is-arena-season-${tier.replaceAll('_', '-')}-frame is-arena-season-palette-${((season - 1) % 4) + 1}-frame`

describe('Season 5 Arena frames', () => {
  it('keeps the award key of every Season 5 tier and adds the Season 5 art on top', () => {
    for (const tier of TIERS) {
      expect(multiplayerFrameClass(arenaKey(5, tier))).toBe(`${baseClass(5, tier)} is-arena-season-5-frame`)
    }
    expect(multiplayerFrameClass('arena_season_s5_champion')).toBe(
      'is-arena-season-frame is-arena-season-champion-frame is-arena-season-palette-1-frame is-arena-season-5-frame',
    )
  })

  it('leaves the frames of Seasons 1 to 4 as they were: Season 3 keeps its stripes', () => {
    for (const season of [1, 2, 3, 4]) {
      for (const tier of TIERS) {
        expect(multiplayerFrameClass(arenaKey(season, tier))).toBe(`${baseClass(season, tier)}${season === 3 ? ' is-arena-season-3-frame' : ''}`)
        expect(multiplayerFrameClass(arenaKey(season, tier))).not.toContain('is-arena-season-5-frame')
      }
    }
    // Season 1 shares the Season 5 palette, and only Season 5 gets the art.
    expect(multiplayerFrameClass('arena_season_s1_champion')).toBe('is-arena-season-frame is-arena-season-champion-frame is-arena-season-palette-1-frame')
  })

  it('gives the art only to Seasons 3 and 5: a season without art keeps the base frame', () => {
    expect(multiplayerArenaSeasonArtClass(3)).toBe('is-arena-season-3-frame')
    expect(multiplayerArenaSeasonArtClass(5)).toBe('is-arena-season-5-frame')
    for (const season of [1, 2, 4, 6, 9]) expect(multiplayerArenaSeasonArtClass(season)).toBeNull()
    expect(multiplayerFrameClass('arena_season_s6_champion')).toBe(baseClass(6, 'champion'))
    // The daily Arena placement frames of Season 5 keep their own look.
    expect(multiplayerFrameClass('arena_champion_s5_a3')).toBe('is-arena-placement-frame is-arena-champion-frame is-arena-palette-1-frame')
  })

  it('keeps the Season 5 names and Σ seals', () => {
    expect(multiplayerMedalLabel('arena_season_s5_champion')).toBe('Campeão geral da Arena — Temporada 5')
    expect(multiplayerMedalLabel('arena_season_s5_third_place')).toBe('3º lugar geral da Arena — Temporada 5')
    expect(multiplayerMedalLabel('arena_season_s5_top_10')).toBe('Top 10 geral da Arena — Temporada 5')
    expect(TIERS.map((tier) => multiplayerMedalIcon(arenaKey(5, tier)))).toEqual(['Σ1', 'Σ2', 'Σ3', 'Σ4', 'Σ5', 'Σ10'])
  })

  it('reaches the seats with the member motion only for members and Patrons', () => {
    expect(playerFrameClasses('arena_season_s5_champion', { isMember: true })).toContain('is-arena-season-5-frame')
    expect(playerFrameClasses('arena_season_s5_champion', { isMember: true })).toContain('is-member-tuned')
    expect(playerFrameClasses('arena_season_s5_champion', { isMember: false, isPatron: true })).toContain('is-member-tuned')
    expect(playerFrameClasses('arena_season_s5_champion', { isMember: false })).not.toContain('is-member-tuned')
    expect(playerFrameClasses('arena_season_s4_champion', { isMember: true })).not.toContain('is-arena-season-5-frame')
  })

  it('renders the Season 5 card and the player frame with the new art, and Season 4 with the old one', () => {
    const award = (id: string, medalKey: string, equipped = false): MultiplayerMedalAward => ({
      id, medalKey, seasonKey: medalKey.includes('_s5_') ? 'arena-season-5' : 'arena-season-4', finalRank: 1, awardedAt: '2026-11-09T04:00:00Z', equipped,
    })
    const view = render(<MultiplayerMedalGallery medals={[award('s5', 'arena_season_s5_champion', true), award('s4', 'arena_season_s4_champion')]} isMember />)
    const [s5Card, s4Card] = Array.from(view.container.querySelectorAll('.multiplayer-medal:not(.is-member-frame-option)'))
    expect(s5Card.className).toContain('is-arena-season-5-frame')
    expect(s5Card.className).toContain('is-arena-season-champion-frame')
    expect(s5Card.className).toContain('is-member-tuned')
    expect(s5Card.textContent).toContain('Campeão geral da Arena — Temporada 5')
    expect(s5Card.textContent).toContain('Somatório da Arena · Temporada 5 · #1')
    expect(s4Card.className).toContain('is-arena-season-champion-frame')
    expect(s4Card.className).not.toContain('is-arena-season-5-frame')
    view.unmount()

    const frames = render(<>
      <PlayerFrame frameKey="arena_season_s5_top_10" isMember><span>CR</span></PlayerFrame>
      <PlayerFrame frameKey="arena_season_s4_top_10" isMember><span>CR</span></PlayerFrame>
    </>)
    const [s5Frame, s4Frame] = Array.from(frames.container.querySelectorAll('.player-actions-profile-frame'))
    expect(s5Frame.className).toContain('is-arena-season-5-frame')
    expect(s5Frame.className).toContain('is-member-tuned')
    expect(s5Frame.querySelector('.player-actions-frame-medal')?.textContent).toBe('Σ10')
    expect(s4Frame.className).not.toContain('is-arena-season-5-frame')
  })
})

// The Season 5 Arena CSS lives in one block of index.css, between its opening and closing comments.
const css = readFileSync(resolve(__dirname, '../src/index.css'), 'utf8')
const A5_START = '/* Arena season frames · Season 5 art'
const A5_END = '/* End of the Season 5 Arena-frame art. */'
const a5Block = css.slice(css.indexOf(A5_START), css.indexOf(A5_END))
const FRAMES = ':is(.player-seat,.player-actions-profile-frame,.multiplayer-medal)'
const MEMBER = `${FRAMES}.is-arena-season-frame.is-arena-season-5-frame.is-member-tuned:not(.is-patron-frame):not(.is-member-frame)`
const FREE = `${FRAMES}.is-arena-season-frame.is-arena-season-5-frame:not(.is-patron-frame):not(.is-member-frame):not(.is-member-tuned)`

describe('Season 5 Arena frame CSS', () => {
  const rules = parseRules(a5Block)
  const rule = (selector: string) => {
    const found = rules.find((r) => r.media === null && r.selector.replace(/\s+/g, ' ') === selector)
    expect(found, selector).toBeDefined()
    return Object.fromEntries(declarations(found!.body).map(({ property, value }) => [property, value]))
  }
  const tierRule = (tier: string) => rule(`${FRAMES}.is-arena-season-5-frame.is-arena-season-${tier}-frame`)

  it('keeps every Season 5 Arena rule in one block that names the Season 5 Arena class', () => {
    expect(css.indexOf(A5_START)).toBeGreaterThan(0)
    expect(css.indexOf(A5_END)).toBeGreaterThan(css.indexOf(A5_START))
    expect(rules.length).toBeGreaterThan(30)
    for (const r of rules.filter((r) => !r.keyframes)) {
      for (const selector of selectorsOf(r.selector)) expect(selector).toContain('.is-arena-season-5-frame')
    }
    // No Season 5 Arena rule anywhere else, so the rules of Seasons 1 to 4 stay the only ones outside.
    const outside = css.slice(0, css.indexOf(A5_START)) + css.slice(css.indexOf(A5_END))
    expect(outside).not.toContain('is-arena-season-5-frame')
  })

  it('keeps the Arena season animation of the earlier seasons running on the Season 5 frames', () => {
    // The base member rule animates every Arena season frame, and nothing in the block turns it off:
    // the only animations of the block are the Season 5 glow, on pseudo-elements.
    expect(css).toContain('animation: var(--season-motion-keyframes, arena-season-orbit) var(--season-frame-duration, 6.2s) var(--season-frame-easing, ease-in-out) infinite')
    const member = rule(MEMBER)
    expect(member.animation).toBeUndefined()
    expect(member['--season-motion-keyframes']).toBeUndefined()
    for (const r of rules.filter((r) => r.media === null && !r.keyframes)) {
      for (const { property, value } of declarations(r.body)) {
        if (!property.startsWith('animation')) continue
        expect(value, r.selector).toMatch(/^arena-s5-glow /)
        for (const selector of selectorsOf(r.selector)) expect(selector).toMatch(/::(before|after)$/)
      }
    }
  })

  it('animates only opacity in its own keyframes and stops the glow under reduced motion', () => {
    const keyframes = rules.filter((r) => r.keyframes)
    expect(keyframes.map((r) => r.selector)).toEqual(['@keyframes arena-s5-glow'])
    for (const [, body] of keyframes[0].body.matchAll(/[^{}]+\{([^}]*)\}/g)) {
      for (const { property } of declarations(body)) expect(['transform', 'opacity']).toContain(property)
    }
    // The 0% keyframe is the resting state: a still capture shows the glow.
    expect(keyframes[0].body.replace(/\s+/g, '')).toContain('0%,100%{opacity:1}')
    const animated = rules.filter((r) => r.media === null && !r.keyframes && declarations(r.body).some((d) => d.property === 'animation'))
      .flatMap((r) => selectorsOf(r.selector))
    const reduced = rules.filter((r) => r.media?.includes('prefers-reduced-motion:reduce')
      && declarations(r.body).some((d) => d.property === 'animation' && d.value === 'none'))
      .flatMap((r) => selectorsOf(r.selector))
    expect(animated.length).toBeGreaterThan(0)
    for (const selector of animated) expect(reduced).toContain(selector)
  })

  it('drifts only the floodlight beam and the metal while the orbit runs', () => {
    // arena-season-orbit animates two background positions, which repeat over the layers: the odd
    // layers stay at 0 0 and the even ones drift. Only the beam (three boxes wide) and the metal
    // (340%) may drift; every other even layer is full-size or spaced, so a position does not move it.
    const layers = splitTopLevel(rule(MEMBER).background)
    expect(layers.length).toBe(8)
    const metal = layers.findIndex((layer) => layer.startsWith('var(--a5-metal)'))
    const beam = layers.findIndex((layer) => layer.startsWith('var(--a5-beam)'))
    expect([beam % 2, metal % 2]).toEqual([1, 1])
    expect(layers[metal]).toContain('0 0/340% 340%')
    expect(layers[beam]).toContain('0 0/300% 100% no-repeat')
    layers.forEach((layer, index) => {
      if (index % 2 === 1 && index !== metal && index !== beam) expect(layer).toMatch(/\/100% 100%|space/)
      if (index % 2 === 0) expect(layer).not.toMatch(/\/(300|340)%/)
    })
    // The band sits in the middle of a layer three boxes wide: at 0% (the resting state) it starts
    // past the right edge, at 100% it ends before the left edge, so it only shows mid-orbit.
    const [start, end] = [...rule(`${FRAMES}.is-arena-season-5-frame`)['--a5-beam'].matchAll(/transparent (\d+(?:\.\d+)?)%/g)].map((m) => Number(m[1]) / 100)
    expect(3 * start).toBeGreaterThanOrEqual(1)
    expect(3 * end - 2).toBeLessThanOrEqual(0)
    // A free frame does not move: no beam, and its metal is drawn once, at its size.
    const free = splitTopLevel(rule(FREE).background)
    expect(free.some((layer) => layer.startsWith('var(--a5-beam)'))).toBe(false)
    expect(free.find((layer) => layer.startsWith('var(--a5-metal)'))).toContain('100% 100%')
  })

  it('lights fewer edges of the scoreboard as the place falls', () => {
    const edges = ['--a5-bulb-top', '--a5-bulb-bottom', '--a5-bulb-left', '--a5-bulb-right']
    const unlit = (tier: string) => edges.filter((edge) => tierRule(tier)[edge] === 'none')
    expect(rule(`${FRAMES}.is-arena-season-5-frame`)['--a5-bulb-top']).toMatch(/^radial-gradient\(/)
    for (const tier of ['champion', 'runner-up', 'third-place']) expect(unlit(tier)).toEqual([])
    expect(unlit('fourth-place')).toEqual(['--a5-bulb-left', '--a5-bulb-right'])
    expect(unlit('fifth-place')).toEqual(['--a5-bulb-bottom', '--a5-bulb-left', '--a5-bulb-right'])
    expect(unlit('top-10')).toEqual(edges)
  })

  it('ranks the six places: a narrower border, a slower and fainter glow and a fainter beam at each step down', () => {
    const order = ['champion', 'runner-up', 'third-place', 'fourth-place', 'fifth-place', 'top-10']
    const widths = order.map((tier) => parseFloat(rule(`${FRAMES}.is-arena-season-frame.is-arena-season-5-frame:not(.is-patron-frame):not(.is-member-frame).is-arena-season-${tier}-frame`)['--achievement-width']))
    for (let i = 1; i < widths.length; i++) expect(widths[i], order[i]).toBeLessThan(widths[i - 1])
    const base = rule(`${FRAMES}.is-arena-season-5-frame`)
    const light = order.map((tier) => ({
      time: parseFloat(tierRule(tier)['--a5-glow-time'] ?? base['--a5-glow-time']),
      alpha: parseFloat(tierRule(tier)['--a5-glow-alpha'] ?? base['--a5-glow-alpha']),
      beam: parseFloat(tierRule(tier)['--a5-beam-peak'] ?? base['--a5-beam-peak']),
    }))
    for (let i = 1; i < light.length; i++) {
      expect(light[i].time, order[i]).toBeGreaterThan(light[i - 1].time)
      expect(light[i].alpha, order[i]).toBeLessThan(light[i - 1].alpha)
      expect(light[i].beam, order[i]).toBeLessThan(light[i - 1].beam)
    }
    // Only the podium wears a metal plate seal and a podium whose step of the place is lit.
    const podium = rule(`${FRAMES}.is-arena-season-5-frame:is(.is-arena-season-champion-frame,.is-arena-season-runner-up-frame,.is-arena-season-third-place-frame)`)
    expect(podium['--a5-seal-ink']).toBe('var(--a5-night)')
    expect([tierRule('champion')['--a5-step-1'], tierRule('runner-up')['--a5-step-2'], tierRule('third-place')['--a5-step-3']]).toEqual(Array(3).fill('var(--a5-step-lit)'))
    expect(base['--a5-step-1']).toBe('none')
  })

  it('marks the season with a T5 plaque, S5 in English', () => {
    const plaque = rules.find((r) => declarations(r.body).some((d) => d.property === 'content' && d.value === '"T5" / ""'))
    expect(plaque).toBeDefined()
    expect(selectorsOf(plaque!.selector)).toEqual([
      '.player-seat.is-arena-season-5-frame .player-seat-frame-icon::after',
      '.multiplayer-medal.is-arena-season-5-frame .multiplayer-medal-icon::after',
      '.player-actions-profile-frame.has-equipped-frame.is-arena-season-5-frame::after',
    ])
    const english = rules.find((r) => r.selector.startsWith(':lang(en)'))
    expect(declarations(english!.body)).toContainEqual({ property: 'content', value: '"S5" / ""' })
  })

  // The declarations of the rules that name a selector, alone or in a list, in source order: the
  // cascade of an equal selector. A media query adds its own rules to the top-level ones.
  const sameSelector = (source: CssRule[], selector: string, media: string | null = null) => source
    .filter((r) => !r.keyframes && (r.media === null || (media !== null && r.media.replace(/\s+/g, '') === media)))
    .filter((r) => selectorsOf(r.selector).includes(selector))
    .flatMap((r) => declarations(r.body))
  const valueOf = (source: CssRule[], selector: string, property: string, media: string | null = null) =>
    sameSelector(source, selector, media).filter((d) => d.property === property).at(-1)?.value
  // The right side of a padding or margin, from its shorthand or its longhand, whichever is last.
  const rightOf = (list: { property: string; value: string }[], box: 'padding' | 'margin') => list.reduce((right, { property, value }) => {
    if (property === `${box}-right`) return parseFloat(value)
    if (property !== box) return right
    const sides = value.split(/\s+/).map(parseFloat)
    return sides[1] ?? sides[0]
  }, 0)

  it('keeps the plaque of a compact card a whole row gap away from the button, the label and the card edge', () => {
    // The card plaque: the T5 plaque rule, then the card size (same selector, later).
    const card = '.multiplayer-medal.is-arena-season-5-frame .multiplayer-medal-icon::after'
    const font = /(\d+(?:\.\d+)?)px\/(\d+(?:\.\d+)?)\s/.exec(valueOf(rules, card, 'font')!)!
    const fontSize = parseFloat(valueOf(rules, card, 'font-size') ?? font[1])
    const [top, , bottom] = valueOf(rules, card, 'padding')!.split(/\s+/).map(parseFloat)
    const border = parseFloat(valueOf(rules, card, 'border')!)
    const height = fontSize * Number(font[2]) + top + bottom + 2 * border
    // translate(-50%,-40%) from top:100%: 60% of the plaque hangs below the seal, which has no border.
    const lift = Number(/translate\(-50%,\s*-(\d+)%\)/.exec(valueOf(rules, card, 'transform')!)![1]) / 100
    expect(valueOf(rules, '.multiplayer-medal.is-arena-season-frame.is-arena-season-5-frame .multiplayer-medal-icon', 'border')).toBe('0')
    const below = height * (1 - lift)
    expect(below).toBeCloseTo(9)
    // The seal keeps that room under it, and the next row of the card starts a row gap below.
    const margin = parseFloat(valueOf(rules, '.multiplayer-medal-grid.is-compact .multiplayer-medal.is-arena-season-5-frame .multiplayer-medal-icon', 'margin-bottom') ?? '0')
    const rowGap = parseFloat(valueOf(parseRules(css), '.multiplayer-medal-grid.is-compact .multiplayer-medal', 'gap')!)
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
    const medias = [null, ...new Set(editorial.filter((r) => r.media && selectorsOf(r.selector).includes(seat)
      && declarations(r.body).some((d) => d.property === 'padding' || d.property === 'padding-right')).map((r) => r.media!.replace(/\s+/g, '')))]
    expect(medias).toContain('@media(max-width:700px)')
    for (const media of medias) {
      const padding = rightOf(sameSelector(editorial, seat, media), 'padding')
      const margin = rightOf(sameSelector(rules, '.room-edition .player-seat.is-arena-season-5-frame .seat-player-name', media), 'margin')
      expect(padding + margin, media ?? 'wide').toBeGreaterThanOrEqual(reach + 4)
    }
  })
})
