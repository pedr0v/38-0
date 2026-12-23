// @vitest-environment jsdom
//
// The engine stores the label of a solo match in the language it was played in, and a save keeps it.
// The Season screen shows every played match in the language of now: a campaign played in one
// language reads as if it had been played in the other two.
import './dom-setup'
import { afterEach, describe, expect, it } from 'vitest'
import { cleanup, render } from '@testing-library/react'
import type { League, Mode } from '../src/engine/sim'
import type { SeasonState } from '../src/engine/season'
import { mulberry32 } from '../src/engine/rng'
import { getLang, LANGS, setLang, type Lang } from '../src/i18n'
import type { GameConfig } from '../src/screens/Home'
import { Season } from '../src/screens/Season'
import { POOLS, runSeason } from './harness'

const noop = () => {}
const original = getLang()
afterEach(() => {
  cleanup()
  setLang(original)
})

// An edge no opponent can answer takes the campaign to the final, through every stage.
const UNBEATABLE = 400

function played(lang: Lang, mode: Mode, league: League, pool: keyof typeof POOLS, seed: number): SeasonState {
  setLang(lang)
  const { season } = runSeason(mode, league, POOLS[pool](), seed, UNBEATABLE)!
  return JSON.parse(JSON.stringify(season)) as SeasonState
}

/** The labels on screen: of the card of the last match and of the list of all. */
function shown(lang: Lang, season: SeasonState) {
  setLang(lang)
  const config: GameConfig = {
    league: season.league, mode: season.mode, formationId: '4-3-3', style: 'balanced', teamName: 'TEST XI',
    encyclopedia: false, manager: false, stars: false, seed: 1,
  }
  const { container, unmount } = render(
    <Season
      season={season} config={config} picks={[]} teamName="TEST XI" encyclopedia={false} rng={mulberry32(1)}
      onChange={noop} onHome={noop} onRematch={noop}
    />,
  )
  const last = container.querySelector('.match-card .round-label')!.textContent
  const matches = [...container.querySelectorAll('.history-list > div')]
    .map((row) => row.textContent!.split(': ')[0].replace(/^\S+ /, '')) // "W FINAL: A 1 × 0 B"
  unmount()
  return { last, matches }
}

describe('played matches follow the language of the game', () => {
  it.each<[Mode, League, keyof typeof POOLS, number, string]>([
    ['champions', 'champions', 'champions', 15, 'Champions · play-off — 1st leg'],
    ['copadobrasil', 'brasileirao', 'brasileiraoCup', 1, 'Round 3'],
    ['facup', 'english', 'englishCup', 1, 'Third Round'],
    ['worldcup', 'wc2026', 'wc2026', 8, 'Round of 32'],
    ['euro', 'euro', 'euro', 1, 'Round of 16'],
    ['copaamerica', 'copaamerica', 'copaamerica', 1, 'Quarterfinal'],
    ['clubworldcup', 'clubworldcup', 'clubworldcup', 1, 'Round of 16'],
    ['libertadores', 'libertadores', 'libertadores', 1, 'Round of 16 — 2nd leg'],
    ['sudamericana', 'sudamericana', 'sudamericana', 33, 'Knockout play-off — 1st leg'],
    ['knockout2002', 'brasileirao', 'brasileirao', 1, 'Quarterfinal — 2nd leg'],
    ['roundRobin', 'english', 'english', 1, 'Round 38'],
  ])('%s', (mode, league, pool, seed, stage) => {
    const saves = LANGS.map((lang) => played(lang, mode, league, pool, seed))
    expect(saves[LANGS.indexOf('en')].history.map((m) => m.label)).toContain(stage)
    if (mode !== 'roundRobin') expect(saves[0].history.at(-1)!.label).toContain('FINAL')
    for (const lang of LANGS) {
      const native = shown(lang, saves[LANGS.indexOf(lang)])
      for (const save of saves) expect(shown(lang, save)).toEqual(native)
    }
  })

  it('names every match of a Champions campaign played in Portuguese', () => {
    const save = played('pt', 'champions', 'champions', 'champions', 15)
    expect(shown('en', save).matches.slice(7)).toEqual([
      'Champions League · league phase · Matchday 8',
      'Champions League · play-off — 1st leg', 'Champions League · play-off — 2nd leg',
      'Round of 16 — 1st leg', 'Round of 16 — 2nd leg',
      'Quarterfinal — 1st leg', 'Quarterfinal — 2nd leg',
      'Semifinal — 1st leg', 'Semifinal — 2nd leg',
      'FINAL',
    ])
    expect(shown('es', save).matches.slice(10)).toEqual([
      'Octavos — ida', 'Octavos — vuelta', 'Cuartos — ida', 'Cuartos — vuelta',
      'Semifinal — ida', 'Semifinal — vuelta', 'FINAL',
    ])
  })
})
