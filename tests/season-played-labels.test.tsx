// @vitest-environment jsdom
//
// The engine stores the label of a solo match in the language it was played in, and a save keeps it.
// The Season screen shows every played match in the language of now: a campaign played in one
// language reads as if it had been played in the other two. So do the names of the national teams
// and the notices of a match (src/storedNames.ts), on the season page and in the live broadcast.
import './dom-setup'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render } from '@testing-library/react'
import type { League, Mode } from '../src/engine/sim'
import { playPlayoffLeg, type SeasonState } from '../src/engine/season'
import { mulberry32 } from '../src/engine/rng'
import { getLang, LANGS, setLang, type Lang } from '../src/i18n'
import type { GameConfig } from '../src/screens/Home'
import { Season } from '../src/screens/Season'
import { playLeaguePhaseRound, POOLS, runSeason, startSeason } from './harness'

vi.mock('../src/engine/sound', () => ({
  isSoundOn: () => false,
  toggleSound: () => false,
  playCardWhistle: vi.fn(),
  playConcededGroan: vi.fn(),
  playFullTimeWhistle: vi.fn(),
  playGoalRoar: vi.fn(),
  playInjuryMurmur: vi.fn(),
  playKickoffWhistle: vi.fn(),
  playPenaltyWhistle: vi.fn(),
  playSiren: vi.fn(),
}))

const noop = () => {}
const original = getLang()
afterEach(() => {
  cleanup()
  vi.useRealTimers()
  setLang(original)
})

// An edge no opponent can answer takes the campaign to the final, through every stage.
const UNBEATABLE = 400

function played(lang: Lang, mode: Mode, league: League, pool: keyof typeof POOLS, seed: number): SeasonState {
  setLang(lang)
  const { season } = runSeason(mode, league, POOLS[pool](), seed, UNBEATABLE)!
  return JSON.parse(JSON.stringify(season)) as SeasonState
}

/** A campaign after `matches` matches. The id picks the venues: the same one gives the same cities. */
function ongoing(lang: Lang, mode: Mode, league: League, pool: keyof typeof POOLS, seed: number, matches: number): SeasonState {
  setLang(lang)
  const { s, rng } = startSeason(mode, league, POOLS[pool](), seed, UNBEATABLE)!
  while (s.history.length < matches && (s.phase === 'league' || s.phase === 'playoffs')) {
    (s.phase === 'league' ? playLeaguePhaseRound : playPlayoffLeg)(s, rng)
  }
  return JSON.parse(JSON.stringify({ ...s, id: 7 })) as SeasonState
}

function page(season: SeasonState, teamName = 'TEST XI', seed = 1) {
  const config: GameConfig = {
    league: season.league, mode: season.mode, formationId: '4-3-3', style: 'balanced', teamName,
    encyclopedia: false, manager: false, stars: false, seed: 1,
  }
  const rng = mulberry32(seed)
  let current = season
  const tree = () => (
    <Season
      season={current} config={config} picks={[]} teamName={teamName} encyclopedia={false} rng={rng}
      onChange={(next) => { current = next; view.rerender(tree()) }} onHome={noop} onRematch={noop}
    />
  )
  const view = render(tree())
  return { ...view, redraw: () => view.rerender(tree()) }
}

/** The labels on screen: of the card of the last match and of the list of all. */
function shown(lang: Lang, season: SeasonState) {
  setLang(lang)
  const { container, unmount } = page(season)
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

/** Every text of the season page. */
function pageText(lang: Lang, season: SeasonState, teamName?: string) {
  setLang(lang)
  const { container, unmount } = page(season, teamName)
  const text = container.textContent!
  unmount()
  return text
}

describe('team names and match notices follow the language of the game', () => {
  it.each<[Mode, League, keyof typeof POOLS, number, number]>([
    ['worldcup', 'wc2026', 'wc2026', 8, 4],
    ['worldcup', 'selecoes', 'selecoes', 1, 4], // its last match has a penalty
    ['worldcup', 'selecoes', 'selecoes', 1, 99],
    ['euro', 'euro', 'euro', 1, 5],
    ['copaamerica', 'copaamerica', 'copaamerica', 1, 5],
    ['season', 'brasileirao', 'brasileirao', 1, 200],
  ])('%s of %s (pool %s, seed %i) after %i matches', (mode, league, pool, seed, matches) => {
    const saves = LANGS.map((lang) => ongoing(lang, mode, league, pool, seed, matches))
    expect(JSON.stringify(saves[0].teams)).not.toBe(JSON.stringify(saves[1].teams))
    for (const [index, lang] of LANGS.entries()) {
      const native = pageText(lang, saves[index])
      for (const save of saves) expect(pageText(lang, save)).toBe(native)
    }
  })

  it('names the opponent and the penalty of a World Cup tie, and keeps the name of the player\'s team', () => {
    const save = ongoing('pt', 'worldcup', 'selecoes', 'selecoes', 1, 4)
    save.teams[save.userIndex].name = 'Alemanha'
    const text = pageText('en', save, 'Alemanha')
    expect(text).toContain('Hungary 1938')
    expect(text).toContain('PENALTY! Víctor Rodríguez Andrade places the ball...')
    expect(text).toContain('Alemanha')
    expect(text).not.toContain('Hungria')
    expect(text).not.toContain('PÊNALTI')
    // What the engine stored is still there.
    expect(save.teams.map((team) => team.name)).toContain('Hungria 1938')
    expect(save.history.at(-1)!.incidents![0].text).toMatch(/^PÊNALTI!/)
  })
})

describe('the live broadcast follows the language of the game', () => {
  /** Kicks off in `from`, goes on in `to`, and reads the board and the play-by-play at full time. */
  function broadcast(from: Lang, to: Lang) {
    const save = ongoing(from, 'worldcup', 'selecoes', 'selecoes', 1, 3)
    vi.useFakeTimers()
    const { container, getByRole, redraw, unmount } = page(save, 'TEST XI', 11) // a match with a penalty
    fireEvent.click(getByRole('button', { name: /^(Jogar|Play|Jugar) / }))
    const board = () => container.querySelector('.broadcast-pitch')!
    expect(board()).toBeTruthy()
    setLang(to)
    redraw()
    const kickoff = board().querySelector('.round-label')!.textContent
    for (let minute = 0; minute < 600 && !board().querySelector('.round-label')!.textContent!.includes('90′'); minute++) {
      act(() => { vi.advanceTimersByTime(240) })
    }
    const result = {
      kickoff,
      scoreline: board().querySelector('.scoreline')!.textContent,
      notices: [...container.querySelectorAll('.commentary .incident')].map((row) => row.textContent),
    }
    unmount()
    vi.useRealTimers()
    return result
  }

  it('on the scoreboard (stage and teams) and in the notices', () => {
    for (const to of LANGS) {
      const native = broadcast(to, to)
      expect(native.notices).toHaveLength(2)
      for (const from of LANGS) expect(broadcast(from, to)).toEqual(native)
    }
    const { kickoff, scoreline, notices } = broadcast('pt', 'en')
    expect(kickoff).toContain('LIVE · Round of 32 · ')
    expect(scoreline).toContain('Hungary 1938')
    expect(notices).toEqual(['40′⚪ PENALTY! Pak Doo-ik places the ball...', '41′⚽ Pak Doo-ik steps up... GOOOAL!'])
  })
})
