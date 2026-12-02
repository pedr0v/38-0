// @vitest-environment jsdom
// The Passport miles frames (migration 0225): at the close of a season from Season 7 on, each player
// gets one medal for the mark the level reached: pass_s<N>_bronze at level 10 (Viajante),
// pass_s<N>_silver at 20 (Explorador), pass_s<N>_gold at 30 (Embaixador). The award has no rank.
// The client reads the key, draws the Passport frame of the season in the metal of the mark and
// writes the season and the level where the other medals write the rank.
import './dom-setup'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { cleanup, render } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { MultiplayerMedalGallery } from '../src/components/MultiplayerMedalGallery'
import { setLang } from '../src/i18n'
import {
  multiplayerFrameClass,
  multiplayerFrameIcon,
  multiplayerFrameLabel,
  multiplayerMedalDescription,
  multiplayerMedalFrameClass,
  multiplayerMedalIcon,
  multiplayerMedalLabel,
  multiplayerPassLevelMedal,
  multiplayerPassportSeasonMedal,
  multiplayerPlayerFrameKey,
  type MultiplayerMedalAward,
} from '../src/multiplayerMedals'
import { passFrameKey } from '../src/multiplayerPass'
import { PASS_MARKS } from '../supabase/functions/_shared/multiplayerPassMiles'
import { createCssResolver } from './css-computed'

const INDEX_CSS = readFileSync(resolve(__dirname, '../src/index.css'), 'utf8')
const LANGS = ['pt', 'en', 'es'] as const

// The award as the server writes it: season_key pass-season-<N>, final_rank null, not equipped.
const award = (medalKey: string): MultiplayerMedalAward => ({
  id: `award-${medalKey}`,
  medalKey,
  seasonKey: `pass-season-${/^pass_s(\d+)_/.exec(medalKey)?.[1] ?? 'x'}`,
  finalRank: null,
  awardedAt: '2026-12-14T03:00:00Z',
  equipped: false,
})

beforeEach(() => setLang('pt'))
afterEach(() => {
  cleanup()
  setLang('pt')
})

describe('Passport miles frames: the key', () => {
  it('reads the season, the metal, the level of the mark and its category', () => {
    expect(multiplayerPassLevelMedal('pass_s7_bronze')).toEqual({ seasonNumber: 7, metal: 'bronze', level: 10, tier: 'viajante' })
    expect(multiplayerPassLevelMedal('pass_s7_silver')).toEqual({ seasonNumber: 7, metal: 'silver', level: 20, tier: 'explorador' })
    expect(multiplayerPassLevelMedal('pass_s7_gold')).toEqual({ seasonNumber: 7, metal: 'gold', level: 30, tier: 'embaixador' })
    expect(multiplayerPassLevelMedal('pass_s8_gold')?.seasonNumber).toBe(8)
    expect(multiplayerPassLevelMedal('pass_s12_silver')).toEqual({ seasonNumber: 12, metal: 'silver', level: 20, tier: 'explorador' })
  })

  it('reads nothing else as a miles frame', () => {
    for (const key of [
      'pass_s0_gold', 'pass_s07_gold', 'pass_s7_platinum', 'pass_s7_', 'pass_s_gold', 'pass_7_gold', 'pass_s7_gold ', ' pass_s7_gold',
      'PASS_S7_GOLD', 'pass_s7_gold_x', 'xpass_s7_gold', 'passport_s7_gold', 'passport_s7_champion', 'arena_season_s7_champion', 'member', '',
    ]) {
      expect(multiplayerPassLevelMedal(key), key).toBeNull()
    }
  })

  it('keeps the frames of the Passport ranking apart from the miles frames', () => {
    expect(multiplayerPassportSeasonMedal('passport_s7_champion')).toEqual({ seasonNumber: 7, tier: 'champion' })
    expect(multiplayerPassLevelMedal('passport_s7_champion')).toBeNull()
    for (const metal of ['bronze', 'silver', 'gold']) {
      expect(multiplayerPassportSeasonMedal(`pass_s7_${metal}`), metal).toBeNull()
    }
    // The ranking frame keeps its own look: no miles class on it.
    expect(multiplayerMedalFrameClass('passport_s7_champion')).toBe('is-passport-season-frame is-passport-champion-frame is-passport-palette-3-frame')
    expect(multiplayerMedalIcon('passport_s7_champion')).toBe('✦')
  })

  it('reads the key that each level gives at the close of the season', () => {
    expect(passFrameKey(7, 30)).toBe('pass_s7_gold')
    expect(passFrameKey(7, 20)).toBe('pass_s7_silver')
    expect(passFrameKey(7, 10)).toBe('pass_s7_bronze')
    expect(passFrameKey(7, 9)).toBeNull()
    // Every level of the trail: a frame from level 10 on, and the mark it reads is the one the
    // level holds.
    for (let level = 1; level <= 30; level += 1) {
      const key = passFrameKey(7, level)
      const mark = [...PASS_MARKS].reverse().find((candidate) => level >= candidate.level) ?? null
      if (!mark) {
        expect(key, `level ${level}`).toBeNull()
        continue
      }
      expect(multiplayerPassLevelMedal(key!), `level ${level}`).toMatchObject({ seasonNumber: 7, level: mark.level, tier: mark.tier })
    }
    // One key per mark: no mark is left without a metal.
    expect(new Set(PASS_MARKS.map((mark) => passFrameKey(7, mark.level))).size).toBe(PASS_MARKS.length)
  })
})

describe('Passport miles frames: seal and frame', () => {
  it('writes the level of the mark on the seal', () => {
    expect(multiplayerMedalIcon('pass_s7_bronze')).toBe('10')
    expect(multiplayerMedalIcon('pass_s7_silver')).toBe('20')
    expect(multiplayerMedalIcon('pass_s7_gold')).toBe('30')
    expect(multiplayerFrameIcon('pass_s9_gold')).toBe('30')
  })

  it('draws the Passport frame of the season, with the cut and the metal of the mark', () => {
    expect(multiplayerMedalFrameClass('pass_s7_gold')).toBe('is-passport-season-frame is-passport-champion-frame is-passport-palette-3-frame is-pass-level-frame is-pass-gold-frame')
    expect(multiplayerMedalFrameClass('pass_s7_silver')).toBe('is-passport-season-frame is-passport-runner-up-frame is-passport-palette-3-frame is-pass-level-frame is-pass-silver-frame')
    expect(multiplayerMedalFrameClass('pass_s7_bronze')).toBe('is-passport-season-frame is-passport-third-place-frame is-passport-palette-3-frame is-pass-level-frame is-pass-bronze-frame')
    // The frame a seat or a profile wears goes through the same class.
    expect(multiplayerFrameClass('pass_s7_gold')).toBe(multiplayerMedalFrameClass('pass_s7_gold'))
    expect(multiplayerMedalFrameClass('pass_s7_gold')).not.toContain('is-participant-frame')
  })

  it.each([[7, 3], [8, 4], [9, 1], [10, 2], [11, 3]])('wears the palette of season %i: %i', (season, palette) => {
    for (const metal of ['bronze', 'silver', 'gold']) {
      const classes = multiplayerMedalFrameClass(`pass_s${season}_${metal}`).split(' ')
      expect(classes.filter((name) => name.startsWith('is-passport-palette-'))).toEqual([`is-passport-palette-${palette}-frame`])
      // The striped cut belongs to the Season 3 ranking frames alone.
      expect(classes).not.toContain('is-passport-season-3-frame')
    }
  })

  it('is worn by a player like any medal frame, member or not', () => {
    expect(multiplayerPlayerFrameKey({ is_member: false, equipped_frame_key: 'pass_s7_gold' })).toBe('pass_s7_gold')
    expect(multiplayerPlayerFrameKey({ is_member: true, equipped_frame_key: 'pass_s7_bronze' })).toBe('pass_s7_bronze')
  })

  it('paints gold, silver and bronze on every surface, and keeps the motion of a member', () => {
    const resolver = createCssResolver([INDEX_CSS], { width: 390 })
    const METALS = {
      gold: { '--medal-accent': '#ad7411', '--medal-mid': '#edbd4f', '--medal-highlight': '#fff0a3' },
      silver: { '--medal-accent': '#697681', '--medal-mid': '#c1cbd3', '--medal-highlight': '#f5f8ff' },
      bronze: { '--medal-accent': '#87492d', '--medal-mid': '#c9835a', '--medal-highlight': '#f3c2a2' },
    } as const
    for (const [metal, tokens] of Object.entries(METALS)) {
      for (const surface of ['multiplayer-medal', 'player-actions-profile-frame', 'player-seat has-equipped-frame']) {
        for (const member of [false, true]) {
          const element = document.createElement('div')
          element.className = `${surface} ${multiplayerMedalFrameClass(`pass_s7_${metal}`)}${member ? ' is-member-tuned' : ''}`
          document.body.append(element)
          const winners = resolver.winners(element)
          const where = `${metal} ${surface}${member ? ' member' : ''}`
          for (const [token, value] of Object.entries(tokens)) expect(winners.get(token)?.value.trim(), `${where} ${token}`).toBe(value)
          // Season 7 wears the Carmim Rosé palette of the Passport.
          expect(winners.get('--passport-base')?.value.trim(), where).toBe('#290d19')
          // A member's Passport frame flows; the miles frames do not switch it off.
          if (member) expect(winners.get('animation')?.value, where).toContain('passport-aurora-flow')
          element.remove()
        }
      }
    }
  })
})

describe('Passport miles frames: texts', () => {
  const LABELS = {
    pt: { gold: 'Passaporte 7 · Embaixador', silver: 'Passaporte 7 · Explorador', bronze: 'Passaporte 7 · Viajante' },
    en: { gold: 'Passport 7 · Ambassador', silver: 'Passport 7 · Explorer', bronze: 'Passport 7 · Traveler' },
    es: { gold: 'Pasaporte 7 · Embajador', silver: 'Pasaporte 7 · Explorador', bronze: 'Pasaporte 7 · Viajero' },
  } as const
  const DESCRIPTIONS = {
    pt: (level: number) => `Moldura do Passaporte da Temporada 7: nível ${level} no Programa de Milhas.`,
    en: (level: number) => `Passport frame of Season 7: level ${level} in the Miles Program.`,
    es: (level: number) => `Marco del Pasaporte de la Temporada 7: nivel ${level} en el Programa de Millas.`,
  } as const
  const SEASON_LINES = {
    pt: (level: number) => `Temporada 7 · nível ${level}`,
    en: (level: number) => `Season 7 · level ${level}`,
    es: (level: number) => `Temporada 7 · nivel ${level}`,
  } as const
  const LEVELS = { gold: 30, silver: 20, bronze: 10 } as const
  const METALS = ['gold', 'silver', 'bronze'] as const

  it.each(LANGS)('names the category and the season: %s', (lang) => {
    setLang(lang)
    for (const metal of METALS) {
      expect(multiplayerMedalLabel(`pass_s7_${metal}`)).toBe(LABELS[lang][metal])
      expect(multiplayerFrameLabel(`pass_s7_${metal}`)).toBe(LABELS[lang][metal])
    }
    expect(multiplayerMedalLabel('pass_s8_gold')).toBe(LABELS[lang].gold.replace('7', '8'))
  })

  it.each(LANGS)('describes the season and the level in one sentence: %s', (lang) => {
    setLang(lang)
    for (const metal of METALS) {
      expect(multiplayerMedalDescription(`pass_s7_${metal}`)).toBe(DESCRIPTIONS[lang](LEVELS[metal]))
    }
    expect(multiplayerMedalDescription('pass_s8_gold')).toBe(DESCRIPTIONS[lang](30).replace('7', '8'))
  })

  it.each(LANGS)('writes the season and the level on the card, never a rank: %s', (lang) => {
    setLang(lang)
    const view = render(<MultiplayerMedalGallery medals={METALS.map((metal) => award(`pass_s7_${metal}`))} isMember={false} />)
    const cards = [...view.container.querySelectorAll('.multiplayer-medal')]
    expect(cards).toHaveLength(METALS.length)
    METALS.forEach((metal, index) => {
      const card = cards[index]
      expect(card.className).toContain(`is-pass-${metal}-frame`)
      expect(card.querySelector('.multiplayer-medal-icon')?.textContent).toBe(String(LEVELS[metal]))
      expect(card.querySelector('.multiplayer-medal-copy strong')?.textContent).toBe(LABELS[lang][metal])
      expect(card.querySelector('.multiplayer-medal-copy p')?.textContent).toBe(DESCRIPTIONS[lang](LEVELS[metal]))
      expect(card.querySelector('.multiplayer-medal-copy small')?.textContent).toBe(SEASON_LINES[lang](LEVELS[metal]))
    })
    expect(view.container.textContent).not.toContain('#')
    expect(view.container.textContent).not.toContain('—')
  })

  it('keeps the line without a rank when a row comes with one, and in the compact cards', () => {
    // The server writes no rank; a row with one still shows the level.
    const view = render(<MultiplayerMedalGallery medals={[{ ...award('pass_s7_gold'), finalRank: 4 }]} isMember compact />)
    const card = view.container.querySelector('.multiplayer-medal.is-pass-level-frame')!
    expect(card.querySelector('.multiplayer-medal-copy small')?.textContent).toBe('Temporada 7 · nível 30')
    expect(card.className).toContain('is-member-tuned')
    expect(card.querySelector('.multiplayer-medal-copy p')).toBeNull()
    expect(card.textContent).not.toContain('#')
  })
})
