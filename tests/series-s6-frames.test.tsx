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
import { animationOf, cascade } from './css-cascade'
import { deltaE76 } from './css-computed'
import { declarations, declared, keyframeSteps, parseRules, selectorsOf } from './css-rules'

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
const tierOf = (key: string) => cutClass(key.split('_').slice(3).join('_'))
const baseClass = (key: string) => {
  const [, , letter] = key.split('_')
  return `is-art-frame is-series-frame is-series-${letter}-frame is-series-${tierOf(key)}-frame`
}

describe('Season 6 division frames', () => {
  it('covers the 19 frames of a season', () => {
    expect(seriesKeys(6)).toHaveLength(19)
    expect(seriesKeys(6)).not.toContain('series_s6_d_relegated')
  })

  it('keeps each award key and adds the Season 6 art on top of the metal and the cut', () => {
    for (const key of seriesKeys(6)) expect(multiplayerFrameClass(key)).toBe(`${baseClass(key)} is-series-s6-frame`)
    expect(multiplayerFrameClass('series_s6_a_champion')).toBe('is-art-frame is-series-frame is-series-a-frame is-series-champion-frame is-series-s6-frame')
    expect(multiplayerFrameClass('series_s6_d_g8')).toBe('is-art-frame is-series-frame is-series-d-frame is-series-zone-frame is-series-s6-frame')
  })

  it('leaves Season 4 on the base frame and Season 5 on its own art', () => {
    for (const key of seriesKeys(4)) expect(multiplayerFrameClass(key)).toBe(baseClass(key))
    for (const key of seriesKeys(5)) expect(multiplayerFrameClass(key)).toBe(`${baseClass(key)} is-series-s5-frame`)
  })

  it('gives the Season 6 art only to Season 6: a season without art keeps the base frame', () => {
    expect(multiplayerSeriesSeasonArtClass(6)).toBe('is-series-s6-frame')
    for (const season of [1, 3, 4, 7, 12]) expect(multiplayerSeriesSeasonArtClass(season)).toBeNull()
    expect(multiplayerFrameClass('series_s7_a_champion')).toBe(baseClass('series_s7_a_champion'))
  })

  it('keeps the Season 6 names and seals', () => {
    expect(multiplayerMedalLabel('series_s6_a_champion')).toBe('Campeão · Série A · Temporada 6')
    expect(multiplayerMedalLabel('series_s6_c_relegated')).toBe('Rebaixado · Série C · Temporada 6')
    expect(multiplayerMedalIcon('series_s6_a_champion')).toBe('♛')
    expect(multiplayerMedalIcon('series_s6_d_g8')).toBe('G8')
  })

  it('reaches the seats with the member motion only for members and Patrons', () => {
    expect(playerFrameClasses('series_s6_a_champion', { isMember: true })).toContain('is-series-s6-frame')
    expect(playerFrameClasses('series_s6_a_champion', { isMember: true })).toContain('is-member-tuned')
    expect(playerFrameClasses('series_s6_a_champion', { isMember: false, isPatron: true })).toContain('is-member-tuned')
    expect(playerFrameClasses('series_s6_a_champion', { isMember: false })).not.toContain('is-member-tuned')
    expect(playerFrameClasses('series_s5_a_champion', { isMember: true })).not.toContain('is-series-s6-frame')
  })
})

// The Season 6 CSS lives in one block of index.css, between its opening and closing comments.
const css = readFileSync(resolve(__dirname, '../src/index.css'), 'utf8')
const S6_START = '/* Division frames · Season 6 art'
const S6_END = '/* End of the Season 6 division-frame art. */'
const s6Block = css.slice(css.indexOf(S6_START), css.indexOf(S6_END))
const rules = parseRules(s6Block)
const allRules = parseRules(css)
const FRAME = ':is(.player-seat,.player-actions-profile-frame,.multiplayer-medal).is-series-s6-frame'
const MEMBER = ':is(.player-seat,.player-actions-profile-frame,.multiplayer-medal).is-member-tuned.is-art-frame.is-series-frame.is-series-s6-frame'
const LAYERS = ['var(--s6-shade)', 'var(--s6-cut)', 'var(--s6-light)', 'var(--s6-grain)', 'var(--s6-leather)', 'var(--art-paint)']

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

describe('Season 6 frame CSS', () => {
  it('keeps every Season 6 rule in one block that names the Season 6 class', () => {
    expect(css.indexOf(S6_START)).toBeGreaterThan(0)
    expect(css.indexOf(S6_END)).toBeGreaterThan(css.indexOf(S6_START))
    expect(rules.length).toBeGreaterThan(20)
    for (const rule of rules.filter((r) => !r.keyframes)) {
      for (const selector of selectorsOf(rule.selector)) expect(selector).toContain('.is-series-s6-frame')
    }
    const outside = css.slice(0, css.indexOf(S6_START)) + css.slice(css.indexOf(S6_END))
    expect(outside).not.toContain('is-series-s6-frame')
  })

  it('moves the polish and the seam only with transform and opacity, and the frame with the tier keyframes', () => {
    const keyframes = rules.filter((rule) => rule.keyframes)
    expect(keyframes.map((rule) => rule.selector).sort()).toEqual([
      '@keyframes series-s6-polish', '@keyframes series-s6-rays-turn', '@keyframes series-s6-seam', '@keyframes series-s6-stripe-drift', '@keyframes series-s6-tuned', '@keyframes series-s6-zone-drift',
    ])
    for (const rule of keyframes.filter((r) => /series-s6-(polish|seam)$/.test(r.selector))) {
      for (const step of Object.values(keyframeSteps(rule))) {
        for (const property of Object.keys(step)) expect(['transform', 'opacity']).toContain(property)
      }
    }
    const animations = rules.filter((rule) => !rule.keyframes).flatMap((rule) => declarations(rule.body)
      .filter((declaration) => declaration.property === 'animation' && declaration.value !== 'none')
      .flatMap(({ value }) => selectorsOf(rule.selector).map((selector) => ({ selector, value }))))
    expect(animations.length).toBeGreaterThan(0)
    for (const { selector, value } of animations) {
      if (selector.includes('::')) expect(value, selector).toMatch(/^series-s6-(polish|seam) /)
      else for (const one of selectorsOf(value)) expect(one, selector).toMatch(/^(series-s6-(tuned|zone-drift|stripe-drift|rays-turn)|series-rays-turn-back) /)
    }
  })

  it('stops every Season 6 animation under reduced motion, with the same selectors', () => {
    const animated = rules.filter((rule) => rule.media === null && !rule.keyframes
      && declarations(rule.body).some((declaration) => declaration.property === 'animation' && declaration.value !== 'none'))
      .flatMap((rule) => selectorsOf(rule.selector))
    const reduced = rules.filter((rule) => rule.media?.includes('prefers-reduced-motion:reduce')
      && declarations(rule.body).some((declaration) => declaration.property === 'animation' && declaration.value === 'none'))
      .flatMap((rule) => selectorsOf(rule.selector))
    expect(animated.length).toBeGreaterThan(0)
    for (const selector of animated) expect(reduced).toContain(selector)
  })

  it('marks the season with a T6 plaque, S6 in English', () => {
    const plaque = rules.find((rule) => declarations(rule.body).some((declaration) => declaration.property === 'content' && declaration.value === '"T6" / ""'))
    expect(plaque).toBeDefined()
    expect(selectorsOf(plaque!.selector)).toEqual([
      '.player-seat.is-series-s6-frame .player-seat-frame-icon::after',
      '.multiplayer-medal.is-series-s6-frame .multiplayer-medal-icon::after',
      '.player-actions-profile-frame.has-equipped-frame.is-series-s6-frame::after',
    ])
    const english = rules.find((rule) => rule.selector.startsWith(':lang(en)'))
    expect(declarations(english!.body)).toContainEqual({ property: 'content', value: '"S6" / ""' })
  })

  it('gives each tier its Season 6 cut and keeps the green and red seals', () => {
    for (const cut of ['champion', 'runner-up', 'zone', 'participant', 'relegated']) {
      expect(Object.keys(ruleOf(`${FRAME}.is-series-${cut}-frame`)), cut).toContain('--art-paint')
    }
    expect(s6Block).toContain('.is-series-s6-frame.is-series-zone-frame .player-seat-frame-icon')
    expect(s6Block).toContain('.is-series-s6-frame.is-series-relegated-frame .player-seat-frame-icon')
  })

  // On the leather only the border, the seal, the seam, the cut and the glow show the série, and
  // they all paint with these metal tokens.
  const metal = (letter: string) => ruleOf(`${FRAME}.is-series-${letter}-frame`)

  it('gives every série its own Season 6 metal', () => {
    for (const letter of SERIES) {
      for (const token of ['--div-1', '--div-2', '--div-3', '--div-deep', '--div-ink', '--div-fire']) expect(metal(letter)[token], `${letter} ${token}`).toMatch(/^#[0-9a-f]{6}$/)
    }
  })

  it('keeps the two cool metals (A diamond, C silver) at least as far apart as the two warm ones (B gold, D copper)', () => {
    const [a, b, c, d] = SERIES.map(metal)
    // Every token is checked before the test fails, so one run shows all the metals to move.
    const closer = ['--div-1', '--div-2', '--div-deep']
      .map((token) => ({ token, cool: deltaE76(a[token], c[token]), warm: deltaE76(b[token], d[token]) }))
      .filter(({ cool, warm }) => cool < warm)
      .map(({ token, cool, warm }) => `${token}: A x C ${cool.toFixed(1)} < B x D ${warm.toFixed(1)}`)
    expect(closer).toEqual([])
    // The border and seal metal: twice the Season 4 distance between A (#93cfe6) and C (#b3bfca).
    expect(deltaE76(a['--div-2'], c['--div-2'])).toBeGreaterThan(2 * deltaE76('#93cfe6', '#b3bfca'))
  })

  it('rims the G and relegation seals with the série metal, inside the seal', () => {
    const rims = rules.filter((rule) => rule.media === null)
      .flatMap((rule) => declarations(rule.body)
        .filter(({ property, value }) => property === 'box-shadow' && value.includes('var(--div-2)'))
        .flatMap(({ value }) => selectorsOf(rule.selector).map((selector) => ({ selector, value }))))
      .filter((rim) => rim.selector.includes('frame-icon') || rim.selector.includes('medal-icon'))
    expect(rims.map((rim) => rim.selector)).toEqual(expect.arrayContaining([
      ':is(.player-seat,.player-actions-profile-frame).is-series-s6-frame:is(.is-series-zone-frame,.is-series-relegated-frame) .player-seat-frame-icon',
      '.multiplayer-medal.is-art-frame.is-series-frame.is-series-s6-frame:is(.is-series-zone-frame,.is-series-relegated-frame) .multiplayer-medal-icon',
    ]))
    for (const rim of rims) expect(rim.value).toMatch(/^inset /)
  })
})

// A frame on its three surfaces: a lobby seat (with the classes Multiplayer.tsx gives it), a gallery
// card and a player frame (the real components).
function frameSurfaces(key: string, member: boolean): Record<'seat' | 'card' | 'frame', Element> {
  const seatClass = `player-seat confirmed ${member ? 'is-member' : ''} ${playerFrameClasses(key, { isMember: member })} has-equipped-medal-frame`
  const award: MultiplayerMedalAward = { id: key, medalKey: key, seasonKey: `series-season-${key.split('_')[1].slice(1)}`, finalRank: 1, awardedAt: '2026-11-30T04:00:00Z', equipped: false }
  return {
    seat: render(<div className={seatClass} />).container.firstElementChild!,
    card: render(<MultiplayerMedalGallery medals={[award]} isMember={member} />).container.querySelector('.multiplayer-medal:not(.is-member-frame-option)')!,
    frame: render(<PlayerFrame frameKey={key} isMember={member}><span>CR</span></PlayerFrame>).container.querySelector('.player-actions-profile-frame')!,
  }
}

describe('Season 6 frame motion', () => {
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
  // The Season 6 keyframes that stand for the Season 4 ones on the six-layer stack.
  const SEASON_6_KEYFRAMES: Record<string, string> = {
    'multiplayer-medal-tuned': 'series-s6-tuned',
    'series-zone-drift': 'series-s6-zone-drift',
    'series-stripe-drift': 'series-s6-stripe-drift',
  }
  // A ray cut: the repeating conic gradient that --series-ray-turn turns, with its centre.
  const RAY_CUT = /^repeating-conic-gradient\(from calc\((-?[\d.]+)deg \+ var\(--series-ray-turn\)\) at (\d+)% (\d+)%,(.*)\)$/
  const rayCut = (cut: string) => {
    const [, start, x, y, list] = RAY_CUT.exec(cut)!
    const stops = selectorsOf(list).map((stop) => {
      const [, colour, from, to] = /^(.*) (-?[\d.]+)deg (-?[\d.]+)deg$/.exec(stop)!
      return { colour, from: Number(from), to: Number(to) }
    })
    const [first, period] = [stops[0].from, stops.at(-1)!.to - stops[0].from]
    return {
      start: Number(start), centre: `${x}% ${y}%`, period,
      colour: (turn: number, angle: number) => {
        const fromStart = (((angle - Number(start) - turn) % 360) + 360) % 360
        const inPeriod = (((fromStart - first) % period) + period) % period + first
        return stops.find(({ from, to }) => inPeriod >= from && inPeriod < to)!.colour
      },
    }
  }
  // The ray cut that a frame paints: the background layer whose custom property holds one.
  const paintedRayCuts = (element: Element) => selectorsOf(cascade(allRules, element, ['background-image', 'background'])?.value ?? '').flatMap((layer) => {
    const name = /^var\((--[\w-]+)\)$/.exec(layer)?.[1]
    const value = name ? cascade(allRules, element, [name])?.value : undefined
    return value !== undefined && RAY_CUT.test(value) ? [value] : []
  })
  // Seconds for the rays to move one period, from the winning animation of the element.
  const secondsPerRayPeriod = (element: Element) => {
    const [rays] = paintedRayCuts(element).map(rayCut)
    const [turn] = animationParts(animationOf(allRules, element)).flatMap(({ name, seconds }) => rayTurnOf(name) === null ? [] : [{ turn: rayTurnOf(name)!, seconds }])
    return turn.seconds * rays.period / turn.turn
  }

  it('plays the Season 4 motion of every tier on the Season 6 member frames, under the polish and the seam', () => {
    for (const key of seriesKeys(6)) {
      const tier = tierOf(key)
      const season4 = frameSurfaces(key.replace('_s6_', '_s4_'), true)
      const season6 = frameSurfaces(key, true)
      for (const surface of ['seat', 'card', 'frame'] as const) {
        const [parts4, parts6] = [animationParts(animationOf(allRules, season4[surface])), animationParts(animationOf(allRules, season6[surface]))]
        expect(parts6, `${key} ${surface}`).toHaveLength(parts4.length)
        parts4.forEach((part4, at) => {
          const part6 = parts6[at]
          expect(part6.rest, `${key} ${surface}`).toBe(part4.rest)
          if (rayTurnOf(part4.name) === null) {
            // A background motion: the Season 6 keyframes of the same motion, for the same time.
            expect(part6.name, `${key} ${surface}`).toBe(SEASON_6_KEYFRAMES[part4.name])
            expect(part6.seconds, `${key} ${surface}`).toBe(part4.seconds)
          } else {
            // The rays: the same direction, and a period goes by in the same time as in Season 4
            // (6 s, 2.5 s on the Série A champion, 10 s back on the runner-up).
            expect(Math.sign(rayTurnOf(part6.name)!), `${key} ${surface}`).toBe(Math.sign(rayTurnOf(part4.name)!))
            expect(secondsPerRayPeriod(season6[surface]), `${key} ${surface}: s per period`).toBeCloseTo(secondsPerRayPeriod(season4[surface]), 2)
          }
        })
      }
      // The polish sways over the champion, the runner-up and the participant; the seam breathes
      // on every tier, inside a seat or a card and inside a player frame.
      for (const surface of ['seat', 'card'] as const) {
        expect(animationOf(allRules, season6[surface], { pseudo: 'before' }), `${key} ${surface}::before`)
          .toBe(['zone', 'relegated'].includes(tier) ? 'none' : 'series-s6-polish var(--s6-polish-time) ease-in-out infinite')
        expect(animationOf(allRules, season6[surface], { pseudo: 'after' }), `${key} ${surface}::after`).toBe('series-s6-seam var(--s6-glow-time) ease-in-out infinite')
      }
      expect(animationOf(allRules, season6.frame, { pseudo: 'before' }), `${key} frame::before`).toBe('series-s6-seam var(--s6-glow-time) ease-in-out infinite')
    }
  })

  it('stops every frame and its polish and seam under reduced motion, on the still Season 6 art', () => {
    const still = ruleOf(MEMBER)
    for (const key of seriesKeys(6)) {
      for (const [surface, element] of Object.entries(frameSurfaces(key, true))) {
        expect(animationOf(allRules, element, { reduced: true }), `${key} ${surface}`).toBe('none')
        for (const pseudo of ['before', 'after'] as const) expect(animationOf(allRules, element, { reduced: true, pseudo }), `${key} ${surface}::${pseudo}`).toBe('none')
        // Every layer at its still size: the whole border metal, the cut at rest, the grain tiled.
        expect(cascade(allRules, element, ['background-size', 'background'], { reduced: true }), `${key} ${surface}`)
          .toMatchObject({ property: 'background-size', value: '100% 100%,100% 100%,100% 100%,96px 96px,100% 100%,100% 100%' })
        expect(cascade(allRules, element, ['background-repeat', 'background'], { reduced: true }), `${key} ${surface}`)
          .toMatchObject({ property: 'background-repeat', value: still['background-repeat'] })
      }
    }
  })

  it('keeps the free frames still', () => {
    for (const key of seriesKeys(6)) {
      for (const [surface, element] of Object.entries(frameSurfaces(key, false))) {
        for (const reduced of [false, true]) {
          expect(animationOf(allRules, element, { reduced }), `${key} ${surface}`).toBe('none')
          for (const pseudo of ['before', 'after'] as const) expect(animationOf(allRules, element, { reduced, pseudo }), `${key} ${surface}::${pseudo}`).toBe('none')
        }
      }
    }
  })

  it('moves the Season 6 layers that stand for the Season 4 ones: the cut as the fill, the border as the border', () => {
    expect(selectorsOf(ruleOf(MEMBER)['background-image'])).toEqual(LAYERS)
    for (const [season4, season6] of Object.entries(SEASON_6_KEYFRAMES)) {
      const steps4 = keyframesOf(season4)
      const steps6 = keyframesOf(season6)
      expect(Object.keys(steps6), season6).toEqual(Object.keys(steps4))
      for (const [step, { 'background-position': position4, ...rest4 }] of Object.entries(steps4)) {
        const { 'background-position': position6, ...rest6 } = steps6[step]
        expect(rest6, `${season6} ${step}`).toEqual(rest4)
        if (position4 === undefined) {
          expect(position6, `${season6} ${step}`).toBeUndefined()
          continue
        }
        const [fill, border] = selectorsOf(position4)
        expect(selectorsOf(position6), `${season6} ${step}`).toEqual(LAYERS.map((layer) => layer === 'var(--s6-cut)' ? fill : layer === 'var(--art-paint)' ? border : '0 0'))
      }
    }
  })

  it('turns the rays about the middle of the frame by whole periods, so every loop joins all the way round', () => {
    // The crown shows the whole turn, so the period must divide 360deg: no ray is wider at a seam.
    const shown = Array.from({ length: 3600 }, (_, i) => (i + 0.5) / 10)
    for (const key of seriesKeys(6).filter((k) => /_(champion|runner_up)$/.test(k))) {
      for (const [surface, element] of Object.entries(frameSurfaces(key, true))) {
        const cuts = paintedRayCuts(element)
        expect(cuts, `${key} ${surface}`).toHaveLength(1)
        const rays = rayCut(cuts[0])
        expect(rays.centre, `${key} ${surface}`).toBe('50% 50%')
        expect(360 % rays.period, `${key} ${surface}`).toBe(0)
        const turns = animationParts(animationOf(allRules, element)).flatMap(({ name }) => rayTurnOf(name) === null ? [] : [rayTurnOf(name)!])
        expect(turns, `${key} ${surface}`).toHaveLength(1)
        const jumps = shown.filter((angle) => rays.colour(turns[0], angle) !== rays.colour(0, angle))
        expect(jumps.length ? `${jumps.length} of ${shown.length} angles jump` : 'no jump', `${key} ${surface}`).toBe('no jump')
        // One period in 2.5 s or more: far below a flash rate (scripts/check-member-frame-motion.mjs).
        expect(Math.abs(secondsPerRayPeriod(element)), `${key} ${surface}`).toBeGreaterThanOrEqual(2.5)
      }
    }
  })

  it('drifts the stripes by whole periods, so every loop joins', () => {
    for (const tier of ['zone', 'relegated']) {
      const motion = ruleOf(`${MEMBER}.is-series-${tier}-frame`)
      const paint = ruleOf(`${FRAME}.is-series-${tier}-frame`)['--art-paint']
      expect(paint, tier).toMatch(/^repeating-linear-gradient\(135deg,/)
      const periods = parseFloat(motion['--series-stripe-period']) / (Number(/ (\d+)px\)$/.exec(paint)![1]) * Math.SQRT2)
      expect(Math.abs(periods - Math.round(periods)), tier).toBeLessThan(1e-3)
      expect(selectorsOf(motion['background-size']).at(-1), tier).toBe('calc(100% + var(--series-stripe-period)) 100%')
    }
    // The G stripes of the cut: a tile joins on both axes, and the climb is whole tiles.
    const [, angle, stripe] = /^repeating-linear-gradient\(([\d.]+)deg,.* (\d+)px\)$/.exec(ruleOf(`${FRAME}.is-series-zone-frame`)['--s6-cut'])!
    const [width, height] = selectorsOf(ruleOf(`${MEMBER}.is-series-zone-frame`)['background-size'])[1].split(' ').map(parseFloat)
    const radians = Number(angle) * Math.PI / 180
    for (const along of [width * Math.sin(radians), height * Math.cos(radians)]) {
      expect(Math.abs(along / Number(stripe) - Math.round(along / Number(stripe)))).toBeLessThan(1e-3)
    }
    const climb = -parseFloat(selectorsOf(keyframesOf('series-s6-zone-drift').to['background-position'])[1].split(' ')[1])
    expect(climb % height).toBe(0)
  })
})
