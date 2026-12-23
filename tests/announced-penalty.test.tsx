// @vitest-environment jsdom
//
// Manager mode: a team change draws the rest of the match again. A penalty already called is still
// taken, with the result it was drawn with; one that nobody has heard of yet is drawn again.
import './dom-setup'
import { act, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { SegmentResult } from '../src/engine/liveMatch'

const script = vi.hoisted(() => ({
  // What the engine draws for each segment the screen asks for, in order.
  draws: [] as ((from: number, to: number) => unknown)[],
  asked: [] as [number, number][],
}))
vi.mock('../src/engine/roster', async (original) => ({
  ...(await original<typeof import('../src/engine/roster')>()),
  generateMatchIncidents: () => [],
}))
vi.mock('../src/engine/liveMatch', async (original) => ({
  ...(await original<typeof import('../src/engine/liveMatch')>()),
  simulateSegment: (...args: Parameters<typeof import('../src/engine/liveMatch').simulateSegment>) => {
    const [from, to] = [args[5], args[6]]
    script.asked.push([from, to])
    return script.draws[script.asked.length - 1]?.(from, to) ?? { goals: [], incidents: [] }
  },
}))

import { buildSeasonFromConfig, buildUserTeam } from '../src/engine/dailyReplay'
import { FORMATIONS } from '../src/engine/formations'
import { resimulateRest } from '../src/engine/liveMatch'
import { mulberry32 } from '../src/engine/rng'
import { autoPickLineup, lineupToXI, type MatchIncident, type RosterPlayer } from '../src/engine/roster'
import { setLang } from '../src/i18n'
import type { GameConfig } from '../src/screens/Home'
import { Season } from '../src/screens/Season'
import { POOLS } from './harness'

type Side = 'user' | 'opp'
type Kick = 'scored' | 'missed'

function penalty(team: Side, kick: Kick, minute: number, taker = `${team} taker`, resultMinute = minute + 1): SegmentResult {
  const call: MatchIncident = { minute, icon: '⚪', text: `Called for ${taker}`, team, penalty: 'call', taker }
  const result: MatchIncident = { minute: resultMinute, icon: kick === 'scored' ? '⚽' : '🧤', text: `${taker} ${kick}`, team, penalty: kick, taker }
  return {
    goals: kick === 'scored' ? [{ minute: resultMinute, team, scorer: taker, penalty: true }] : [],
    incidents: [call, result],
  }
}
const goal = (minute: number, team: Side, scorer: string): SegmentResult => ({ goals: [{ minute, team, scorer }], incidents: [] })
const together = (...parts: SegmentResult[]): SegmentResult => ({
  goals: parts.flatMap((part) => part.goals).sort((a, b) => a.minute - b.minute),
  incidents: parts.flatMap((part) => part.incidents).sort((a, b) => a.minute - b.minute),
})

describe('resimulateRest', () => {
  const nothing = () => ({ goals: [], incidents: [] })

  it.each([
    ['user', 'scored'], ['user', 'missed'], ['opp', 'scored'], ['opp', 'missed'],
  ] as const)('keeps the kick of a penalty already called (%s, %s) and draws from the minute it is settled', (team, kick) => {
    const drawn = together(goal(3, 'user', 'Early'), penalty(team, kick, 20), goal(30, 'opp', 'Late'))
    const redraw = vi.fn(() => goal(35, 'user', 'New'))
    const after = resimulateRest(drawn.goals, drawn.incidents, 20, redraw)
    expect(redraw).toHaveBeenCalledExactlyOnceWith(21)
    // The 3D pitch follows a moment by its object: a copy would be another penalty.
    expect(after.incidents).toHaveLength(2)
    after.incidents.forEach((incident, index) => expect(incident).toBe(drawn.incidents[index]))
    expect(after.events.map((event) => event.scorer)).toEqual(['Early', ...(kick === 'scored' ? [`${team} taker`] : []), 'New'])
    if (kick === 'scored') expect(after.events[1]).toBe(drawn.goals[1])
  })

  it('draws again a penalty that was not called yet', () => {
    const drawn = penalty('opp', 'scored', 20)
    const redraw = vi.fn(nothing)
    expect(resimulateRest(drawn.goals, drawn.incidents, 19, redraw)).toEqual({ events: [], incidents: [] })
    expect(redraw).toHaveBeenCalledExactlyOnceWith(19)
  })

  it('leaves a penalty already taken as it was, once', () => {
    const drawn = penalty('opp', 'scored', 20)
    const redraw = vi.fn(nothing)
    expect(resimulateRest(drawn.goals, drawn.incidents, 21, redraw)).toEqual({ events: drawn.goals, incidents: drawn.incidents })
    expect(redraw).toHaveBeenCalledExactlyOnceWith(21)
  })

  it('keeps the call and the kick when the pitch called it ahead of the clock', () => {
    const drawn = together(penalty('opp', 'scored', 20), penalty('user', 'missed', 40))
    const redraw = vi.fn(nothing)
    const after = resimulateRest(drawn.goals, drawn.incidents, 19, redraw, (call) => call === drawn.incidents[0])
    expect(after).toEqual({ events: drawn.goals, incidents: drawn.incidents.slice(0, 2) })
    expect(redraw).toHaveBeenCalledExactlyOnceWith(21)
  })

  it('keeps the kicks of both teams called at once, and only those', () => {
    const drawn = together(penalty('user', 'scored', 20), penalty('opp', 'missed', 20))
    const redraw = vi.fn(nothing)
    expect(resimulateRest(drawn.goals, drawn.incidents, 20, redraw)).toEqual({ events: drawn.goals, incidents: drawn.incidents })
    const apart = together(penalty('user', 'scored', 20), penalty('opp', 'scored', 21))
    const after = resimulateRest(apart.goals, apart.incidents, 20, redraw)
    expect(after.events.map((event) => event.team)).toEqual(['user'])
    expect(after.incidents.map((incident) => incident.team)).toEqual(['user', 'user'])
  })

  it('keeps each goal once when both teams score the penalties called at once', () => {
    const drawn = together(penalty('user', 'scored', 20), penalty('opp', 'scored', 20))
    const after = resimulateRest(drawn.goals, drawn.incidents, 20, nothing)
    expect(after).toEqual({ events: drawn.goals, incidents: drawn.incidents })
  })

  it.each([['user', 'opp'], ['opp', 'user']] as const)('keeps the order of the results drawn in the same minute (%s called first)', (first, second) => {
    const [one, other] = [penalty(first, 'scored', 20), penalty(second, 'scored', 20)]
    const card: MatchIncident = { minute: 21, icon: '🟨', text: 'Booked' }
    const drawn: SegmentResult = {
      goals: [...other.goals, ...one.goals],
      incidents: [one.incidents[0], other.incidents[0], other.incidents[1], card, one.incidents[1]],
    }
    const after = resimulateRest(drawn.goals, drawn.incidents, 20, nothing)
    expect(after.events.map((event) => event.team)).toEqual([second, first])
    expect(after.incidents).toHaveLength(5)
    after.incidents.forEach((incident, index) => expect(incident).toBe(drawn.incidents[index]))
  })

  it('does not count again an earlier penalty goal of the team whose penalty was called', () => {
    const drawn = together(penalty('opp', 'scored', 8), penalty('opp', 'scored', 20))
    const after = resimulateRest(drawn.goals, drawn.incidents, 20, nothing)
    expect(after).toEqual({ events: drawn.goals, incidents: drawn.incidents })
  })

  it('drops a second penalty goal the first change drew when the team changes again before the kick', () => {
    const called = penalty('opp', 'scored', 20)
    const first = resimulateRest(called.goals, called.incidents, 20, () => penalty('opp', 'scored', 60))
    expect(first.events.map((event) => event.minute)).toEqual([21, 61])
    const second = resimulateRest(first.events, first.incidents, 20, nothing)
    expect(second).toEqual({ events: called.goals, incidents: called.incidents })
  })

  it('keeps a call and its kick drawn in the last minute of a period', () => {
    const drawn = penalty('opp', 'missed', 90, 'Late taker', 90)
    const redraw = vi.fn(nothing)
    expect(resimulateRest([], drawn.incidents, 89, redraw, () => true).incidents).toEqual(drawn.incidents)
    expect(redraw).toHaveBeenCalledExactlyOnceWith(90)
  })
})

describe('a penalty called on the radio before a change', () => {
  beforeEach(() => {
    localStorage.clear()
    setLang('en')
    script.draws = []
    script.asked = []
    vi.useFakeTimers()
  })
  afterEach(() => { vi.useRealTimers() })

  function mountMatch() {
    const pool = POOLS.english()
    const roster: RosterPlayer[] = pool.slice(0, 2).flatMap((squad) => squad.players.slice(0, 13).map((player) => ({
      name: `${player.name} ${squad.year}`, pos: [...player.pos], overall: player.overall,
      club: squad.club, year: squad.year, squadId: squad.id,
      yellowCards: 0, suspendedGames: 0, injuredGames: 0, fatigue: 0,
    })))
    const formation = FORMATIONS.find((item) => item.id === '4-3-3')!
    const lineup = autoPickLineup(roster, formation)
    const xi = lineupToXI(roster, lineup, formation)
    const config: GameConfig = { league: 'english', mode: 'roundRobin', formationId: '4-3-3', style: 'balanced', teamName: 'Test FC', encyclopedia: false, manager: true, stars: false, seed: 77 }
    const rng = mulberry32(77)
    const { season } = buildSeasonFromConfig(config, buildUserTeam(config, xi), xi, rng, undefined, { pool: () => pool })
    render(<Season season={season} config={config} picks={[]} teamName="Test FC" encyclopedia={false}
      manager={{ roster, style: 'balanced', initialFormationId: '4-3-3' }} initialLineup={lineup}
      rng={rng} onChange={() => {}} onHome={() => {}} onRematch={() => {}} />)
    fireEvent.click(document.querySelector<HTMLButtonElement>('.season-actions .play-primary')!)
    return { taker: roster[lineup[9]!].name }
  }

  const tick = () => act(() => { vi.advanceTimersByTime(240) })
  const shows = (text: string) => document.body.textContent!.includes(text)
  const times = (text: string) => document.body.textContent!.split(text).length - 1
  const until = (reached: () => boolean) => {
    for (let i = 0; i < 1200 && !reached(); i++) tick()
    expect(reached()).toBe(true)
  }
  const score = () => {
    const line = document.querySelector('.scoreline')!
    const goals = line.querySelector('.score')!.textContent!.split(' × ').map(Number)
    return line.textContent!.startsWith('Test FC') ? goals : goals.reverse()
  }
  const pause = () => fireEvent.click(screen.getByRole('button', { name: /Take a break/ }))
  const playOn = () => fireEvent.click(screen.getByRole('button', { name: /Play on/ }))
  const changes = {
    'a new formation': () => fireEvent.click(screen.getByRole('button', { name: '4-4-2' })),
    'the taker off': () => substitute(9),
    'the keeper off': () => substitute(0),
  }
  function substitute(slot: number) {
    fireEvent.click(document.querySelectorAll('.pause-panel .slot-row')[slot])
    fireEvent.click([...document.querySelectorAll('.choice-list .slot-btn')].find((row) => !row.querySelector('.already-on'))!)
  }

  const cases = (['user', 'opp'] as const).flatMap((team) => (['scored', 'missed'] as const).flatMap((kick) =>
    (Object.keys(changes) as (keyof typeof changes)[]).map((change) => ({ team, kick, change }))))
  it.each(cases)('is taken as it was drawn after $change ($team, $kick)', ({ team, kick, change }) => {
    script.draws = [
      () => together(penalty(team, kick, 4), goal(9, 'opp', 'Dropped scorer')),
      () => goal(8, 'user', 'New scorer'),
    ]
    mountMatch()
    until(() => shows('Called for'))
    expect(shows(`${team} taker ${kick}`)).toBe(false)
    pause()
    changes[change]()
    playOn()
    expect(script.asked).toEqual([[0, 45], [5, 45]])
    until(() => shows('New scorer'))
    expect(times(`${team} taker ${kick}`)).toBe(1)
    expect(times('Called for')).toBe(1)
    until(() => shows('HALF-TIME'))
    expect(shows('Dropped scorer')).toBe(false)
    const goals = { user: 1, opp: 0 }
    if (kick === 'scored') goals[team]++
    expect(score()).toEqual([goals.user, goals.opp])
  })

  it('does not leave the goal of a later penalty behind when the team changes twice before the kick', () => {
    script.draws = [() => penalty('opp', 'scored', 4), () => penalty('opp', 'scored', 30, 'Second taker')]
    mountMatch()
    until(() => shows('Called for'))
    pause()
    changes['a new formation']()
    playOn()
    pause()
    changes['the keeper off']()
    playOn()
    expect(script.asked).toEqual([[0, 45], [5, 45], [5, 45]])
    until(() => shows('HALF-TIME'))
    expect(times('opp taker scored')).toBe(1)
    expect(shows('Second taker')).toBe(false)
    expect(score()).toEqual([0, 1])
  })

  it('is drawn again when the break comes before the call', () => {
    script.draws = [() => penalty('opp', 'scored', 20), () => goal(25, 'user', 'New scorer')]
    mountMatch()
    for (let i = 0; i < 5; i++) tick()
    pause()
    changes['a new formation']()
    playOn()
    expect(script.asked[1][0]).toBeLessThan(20)
    until(() => shows('HALF-TIME'))
    expect(shows('New scorer')).toBe(true)
    expect(shows('Called for')).toBe(false)
    expect(shows('opp taker')).toBe(false)
  })

  it('leaves the draw alone when nothing was changed', () => {
    script.draws = [() => penalty('opp', 'scored', 4)]
    mountMatch()
    until(() => shows('Called for'))
    pause()
    playOn()
    until(() => shows('HALF-TIME'))
    expect(script.asked).toEqual([[0, 45]])
    expect(times('opp taker scored')).toBe(1)
  })

  it.each([
    { minute: 44, half: 0 },
    { minute: 89, half: 1 },
  ])('is taken at the end of the half when it is called at $minute minutes', ({ minute, half }) => {
    const late = () => penalty('opp', 'scored', minute)
    script.draws = half ? [() => goal(2, 'user', 'Early'), late] : [late]
    mountMatch()
    if (half) {
      until(() => shows('HALF-TIME'))
      fireEvent.click(screen.getByRole('button', { name: /Play on|2nd half/i }))
    }
    until(() => shows('Called for'))
    pause()
    changes['the keeper off']()
    playOn()
    expect(script.asked.at(-1)).toEqual([minute + 1, minute + 1])
    until(() => shows('opp taker scored'))
    expect(times('opp taker scored')).toBe(1)
    if (!half) {
      until(() => shows('HALF-TIME'))
      fireEvent.click(screen.getByRole('button', { name: /Play on|2nd half/i }))
      expect(script.asked.at(-1)).toEqual([45, 90])
      for (let i = 0; i < 20; i++) tick()
      expect(times('opp taker scored')).toBe(1)
    }
  })
})
