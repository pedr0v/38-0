import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { playerFrameClasses } from '../src/components/playerFrameClasses'
import { setLang } from '../src/i18n'
import {
  multiplayerFrameClass,
  multiplayerMedalDescription,
  multiplayerMedalIcon,
  multiplayerMedalLabel,
  multiplayerSeriesMetalName,
  multiplayerSeriesSeasonMedal,
} from '../src/multiplayerMedals'

afterEach(() => setLang('pt'))

describe('division frames', () => {
  it('reads the season, the série, the tier and the G zone from the key', () => {
    expect(multiplayerSeriesSeasonMedal('series_s4_a_champion')).toEqual({ seasonNumber: 4, series: 'A', tier: 'champion', zoneSize: null })
    expect(multiplayerSeriesSeasonMedal('series_s4_c_g6')).toEqual({ seasonNumber: 4, series: 'C', tier: 'zone', zoneSize: 6 })
    expect(multiplayerSeriesSeasonMedal('series_s12_d_participant')).toMatchObject({ seasonNumber: 12, series: 'D', tier: 'participant' })
    expect(multiplayerSeriesSeasonMedal('series_s4_e_champion')).toBeNull()
    expect(multiplayerSeriesSeasonMedal('passport_s4_champion')).toBeNull()
  })

  it('takes the metal from the série and the cut from the tier', () => {
    expect(multiplayerFrameClass('series_s4_a_champion')).toBe('is-art-frame is-series-frame is-series-a-frame is-series-champion-frame')
    expect(multiplayerFrameClass('series_s4_b_runner_up')).toContain('is-series-runner-up-frame')
    expect(multiplayerFrameClass('series_s4_d_g8')).toContain('is-series-d-frame is-series-zone-frame')
    expect(multiplayerFrameClass('series_s4_c_relegated')).toContain('is-series-relegated-frame')
    expect(['A', 'B', 'C', 'D'].map((series) => multiplayerSeriesMetalName(series as 'A'))).toEqual(['Diamante', 'Ouro', 'Prata', 'Bronze'])
  })

  it('names every tier in Portuguese, with the G zone of the série', () => {
    expect(multiplayerMedalLabel('series_s4_a_champion')).toBe('Campeão · Série A · Temporada 4')
    expect(multiplayerMedalLabel('series_s4_b_runner_up')).toBe('Vice-campeão · Série B · Temporada 4')
    expect(multiplayerMedalLabel('series_s4_a_g4')).toBe('G4 · Série A · Temporada 4')
    expect(multiplayerMedalLabel('series_s4_d_g8')).toBe('G8 · Série D · Temporada 4')
    expect(multiplayerMedalLabel('series_s4_c_participant')).toBe('Participante · Série C · Temporada 4')
    expect(multiplayerMedalLabel('series_s4_b_relegated')).toBe('Rebaixado · Série B · Temporada 4')
    expect(multiplayerMedalDescription('series_s4_a_champion')).toBe('Campeão da Série A na Temporada 4. Moldura Diamante para sempre.')
    expect(multiplayerMedalDescription('series_s4_a_g4')).toBe('Terminou no G4 da Série A na Temporada 4.')
    expect(multiplayerMedalDescription('series_s4_c_g6')).toBe('Subiu da Série C pelo G6 na Temporada 4.')
  })

  it('names the tiers in English and Spanish with division numbers', () => {
    setLang('en')
    expect(multiplayerMedalLabel('series_s4_a_g4')).toBe('Top 4 · Division 1 · Season 4')
    expect(multiplayerMedalLabel('series_s4_c_g6')).toBe('Promoted · Division 3 · Season 4')
    expect(multiplayerMedalIcon('series_s4_b_participant')).toBe('2')
    setLang('es')
    expect(multiplayerMedalLabel('series_s4_b_relegated')).toBe('Descendido · División 2 · Temporada 4')
  })

  it('gives each tier its own seal', () => {
    expect(multiplayerMedalIcon('series_s4_a_champion')).toBe('♛')
    expect(multiplayerMedalIcon('series_s4_a_runner_up')).toBe('2')
    expect(multiplayerMedalIcon('series_s4_c_g6')).toBe('G6')
    expect(multiplayerMedalIcon('series_s4_b_participant')).toBe('B')
    expect(multiplayerMedalIcon('series_s4_a_relegated')).toBe('▼')
  })

  it('animates the division frames for members and Patrons only', () => {
    expect(playerFrameClasses('series_s4_a_champion', { isMember: true })).toContain('is-member-tuned')
    expect(playerFrameClasses('series_s4_a_champion', { isMember: false, isPatron: true })).toContain('is-member-tuned')
    expect(playerFrameClasses('series_s4_a_champion', { isMember: false, isPatron: false })).not.toContain('is-member-tuned')
  })
})

describe('division frame border stripes', () => {
  const css = readFileSync(resolve(__dirname, '../src/index.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')
  // The top-level rule (not the indented reduced-motion one) whose last selector is `selector`.
  const ruleOf = (selector: string) => {
    const head = `\n${selector}{`
    const at = css.indexOf(head)
    expect(at, selector).toBeGreaterThan(-1)
    expect(css.indexOf(head, at + 1), selector).toBe(-1)
    return Object.fromEntries(css.slice(at + head.length, css.indexOf('}', at)).split(';').map((part) => part.trim()).filter(Boolean)
      .map((part) => [part.slice(0, part.indexOf(':')).trim(), part.slice(part.indexOf(':') + 1).trim().replace(/\s+/g, ' ')]))
  }
  const layers = (value: string) => value.split(/,(?![^(]*\))/).map((layer) => layer.trim())
  const driftOf = (name: string) => {
    const steps = new RegExp(`@keyframes ${name}\\{\\s*from\\{background-position:([^}]*)\\}\\s*to\\{background-position:([^}]*)\\}\\s*\\}`).exec(css)
    expect(steps, name).not.toBeNull()
    return { from: layers(steps![1]), to: layers(steps![2]) }
  }
  const MEMBER = ':is(.player-seat,.player-actions-profile-frame,.multiplayer-medal).is-member-tuned.is-series-frame'

  // The member G zone and relegation borders drift. The frame width is not a whole number of stripe
  // periods, so a frame-sized border image that repeats shows its edge, a cut stripe, travelling
  // left from the right corner. The border image is one drift wider than the frame instead.
  it('drifts the G and relegation border stripes on an image one drift wider than the frame, with no seam', () => {
    for (const [tier, keyframes, fill] of [['zone', 'series-zone-drift', '20px 15px'], ['relegated', 'series-stripe-drift', '100% 100%']]) {
      const motion = ruleOf(`${MEMBER}.is-series-${tier}-frame`)
      expect(motion.animation, tier).toMatch(new RegExp(`^${keyframes} `))
      // Only the border layer (the second) changes: the fill keeps its size and repeat.
      expect(layers(motion['background-size']), tier).toEqual([fill, 'calc(100% + var(--series-stripe-period)) 100%'])
      expect(layers(motion['background-repeat']), tier).toEqual(['repeat', 'no-repeat'])
      // One cycle moves the border exactly the extra width, so the image edge never shows.
      const drift = driftOf(keyframes)
      expect(drift.from[1], tier).toBe('0 0')
      expect(drift.to[1], tier).toBe('calc(-1 * var(--series-stripe-period)) 0')
      // 135deg stripes repeat every period x √2 along x. The drift is whole periods, so the loop joins.
      const paint = ruleOf(`.multiplayer-medal.is-member-tuned.is-series-${tier}-frame`)['--art-paint']
      expect(paint, tier).toMatch(/^repeating-linear-gradient\(135deg,/)
      const periods = parseFloat(motion['--series-stripe-period']) / (Number(/ (\d+)px\)$/.exec(paint)![1]) * Math.SQRT2)
      expect(Math.round(periods), tier).toBeGreaterThan(0)
      expect(Math.abs(periods - Math.round(periods)), tier).toBeLessThan(1e-3)
    }
  })
})
