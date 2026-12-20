// @vitest-environment jsdom
//
// How often the season screen does its work for a manager. The parent hands it new callbacks and a
// new config object on many renders; the mid-season draft opens once when it falls due, and the
// next-match odds are worked out again only when one of their inputs changes.
import './dom-setup'
import { act, cleanup, render, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { FORMATIONS, type Formation } from '../src/engine/formations'
import { fatiguePenaltyFor, projectedFatigue, ratingInSlotWith } from '../src/engine/roster'
import { formBonus } from '../src/engine/season'
import { combineMods, formationMods, STYLE_MODS } from '../src/engine/sim'
import { ratingsFromXI } from '../src/engine/team'
import { setLang } from '../src/i18n'
import type { GameConfig } from '../src/screens/Home'
import { Season, type ManagerConfig } from '../src/screens/Season'
import { POOLS, startSeason } from './harness'

const harness = vi.hoisted(() => ({
  midSeasonDue: false,
  draftGate: null as Promise<void> | null,
  matchOdds: vi.fn(),
  trackEvent: vi.fn(),
}))

vi.mock('../src/engine/season', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/engine/season')>()
  return {
    ...actual,
    managerMidSeasonDraftReady: (...args: Parameters<typeof actual.managerMidSeasonDraftReady>) =>
      harness.midSeasonDue || actual.managerMidSeasonDraftReady(...args),
  }
})

vi.mock('../src/gameFlow', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/gameFlow')>()
  return {
    ...actual,
    startMidSeasonDraftFlow: vi.fn(async (...args: Parameters<typeof actual.startMidSeasonDraftFlow>) => {
      await harness.draftGate
      return actual.startMidSeasonDraftFlow(...args)
    }),
  }
})

vi.mock('../src/engine/sim', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/engine/sim')>()
  harness.matchOdds.mockImplementation(actual.matchOdds)
  return { ...actual, matchOdds: harness.matchOdds }
})

vi.mock('../src/analytics', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/analytics')>()
  harness.trackEvent.mockImplementation(actual.trackEvent)
  return { ...actual, trackEvent: harness.trackEvent }
})

const { startMidSeasonDraftFlow } = await import('../src/gameFlow')

const formation = FORMATIONS.find((entry) => entry.id === '4-3-3')!
const pool = POOLS.english()
// A manager squad of real players, so the mid-season draft can be built from the league's pool.
function managerOf(shape: Formation, fatigue?: (pos: string[]) => number): ManagerConfig {
  return {
    initialFormationId: shape.id,
    style: 'balanced',
    roster: shape.slots.map((slot, index) => {
      const player = pool[index].players.find((entry) => entry.pos.includes(slot.pos)) ?? pool[index].players[0]
      return {
        ...player, club: pool[index].club, year: pool[index].year, squadId: pool[index].id,
        yellowCards: 0, suspendedGames: 0, injuredGames: 0, fatigue: fatigue?.(player.pos) ?? 0,
      }
    }),
  }
}
const manager = managerOf(formation)
const lineup = formation.slots.map((_, index) => index)

function managerSeason(shape = formation, squad = manager) {
  const started = startSeason('roundRobin', 'english', pool, 21, 0)
  if (!started) throw new Error('no season')
  const config: GameConfig = {
    league: 'english', mode: 'roundRobin', formationId: shape.id, style: 'balanced', teamName: 'TEST XI',
    encyclopedia: false, manager: true, stars: false, seed: 21,
  }
  // A new set of callbacks and a new config object, as a parent re-render hands them down.
  const startingLineup = shape.slots.map((_, index) => index)
  const screen = (initialLineup = startingLineup, withManager: ManagerConfig | null = squad) => (
    <Season season={started.s} config={{ ...config }} picks={[]} teamName={config.teamName} encyclopedia={false}
      rng={started.rng} manager={withManager ?? undefined} initialLineup={initialLineup} onLineupChange={() => {}}
      onChange={() => {}} onHome={() => {}} onRematch={() => {}} />
  )
  return Object.assign(screen, { season: started.s })
}

const opened = () => harness.trackEvent.mock.calls.filter(([name]) => name === 'midseason_draft_opened')

beforeEach(() => {
  setLang('en')
  localStorage.clear()
  harness.midSeasonDue = false
  harness.draftGate = null
  harness.matchOdds.mockClear()
  harness.trackEvent.mockClear()
  vi.mocked(startMidSeasonDraftFlow).mockClear()
})
afterEach(cleanup)

it('opens the mid-season draft once when it falls due, while the parent keeps re-rendering it', async () => {
  harness.midSeasonDue = true
  let release = () => {}
  harness.draftGate = new Promise<void>((resolve) => { release = resolve })
  const screen = managerSeason()
  const view = render(screen())
  await act(async () => {})
  expect(startMidSeasonDraftFlow).toHaveBeenCalledTimes(1)

  // New callbacks and a new config while the draft loads: no second draft, and the first still opens.
  view.rerender(screen())
  await act(async () => {})
  view.rerender(screen())
  await act(async () => { release() })
  await waitFor(() => expect(opened()).toHaveLength(1))
  expect(startMidSeasonDraftFlow).toHaveBeenCalledTimes(1)
})

it('works the next-match odds out again for a new lineup only, not for new callbacks', async () => {
  const screen = managerSeason()
  const view = render(screen())
  await act(async () => {})
  const first = harness.matchOdds.mock.calls.length
  expect(first).toBeGreaterThan(0)

  view.rerender(screen())
  view.rerender(screen())
  await act(async () => {})
  expect(harness.matchOdds.mock.calls.length).toBe(first)

  // The first two starters swap places: the team on the pitch changes, so do its odds.
  view.rerender(screen([lineup[1], lineup[0], ...lineup.slice(2)]))
  await act(async () => {})
  expect(harness.matchOdds.mock.calls.length).toBeGreaterThan(first)
})

it('opens the mid-season draft once when the manager appears with the draft already due', async () => {
  harness.midSeasonDue = true
  const screen = managerSeason()
  const view = render(screen(lineup, null))
  await act(async () => {})
  expect(startMidSeasonDraftFlow).not.toHaveBeenCalled()
  view.rerender(screen())
  await act(async () => {})
  expect(startMidSeasonDraftFlow).toHaveBeenCalledTimes(1)
})

// A shape whose own formation modifiers are not neutral, so a missing one shows in the odds.
const lopsided = FORMATIONS.find((entry) => {
  const mods = formationMods(entry)
  return Math.abs(mods.own - 1) > 0.01 || Math.abs(mods.opp - 1) > 0.01
})!

// The team the next-match odds are worked out for: the last one handed to the odds.
const oddsTeam = () => harness.matchOdds.mock.calls.at(-1)![0] as { ratings: ReturnType<typeof ratingsFromXI>; mods: { own: number; opp: number } }

it('works the next-match odds out for the starters at the whistle, with the form of each and the mods of the shape', async () => {
  // Outfield players one step from a fatigue penalty: a single minute on the pitch would tip it.
  const edge = Array.from({ length: 6_000 }, (_, i) => 36 + i / 100)
    .find((f) => fatiguePenaltyFor(f + 12 / 90) !== fatiguePenaltyFor(f))!
  const tired = managerOf(lopsided, (pos) => (pos.includes('GOL') ? 0 : edge))
  const screen = managerSeason(lopsided, tired)
  tired.roster.forEach((player, index) => { screen.season.playerForm[player.name] = index % 2 ? 3 : -3 })
  render(screen())
  await act(async () => {})

  const xi = lopsided.slots.map((slot, index) => {
    const player = tired.roster[index]
    return {
      pos: slot.pos,
      overall: Math.max(20, ratingInSlotWith(player, slot.pos, projectedFatigue(player, 0)) + formBonus(screen.season, player.name)),
    }
  })
  const team = oddsTeam()
  expect(team.ratings).toEqual(ratingsFromXI(xi))
  expect(team.mods).toEqual(combineMods(STYLE_MODS.balanced, formationMods(lopsided)))
  // The two readings the test is built on do differ, so the match above says something.
  expect(ratingsFromXI(xi.map((entry, index) => ({
    ...entry,
    overall: entry.overall - fatiguePenaltyFor(projectedFatigue(tired.roster[index], 1)) + fatiguePenaltyFor(projectedFatigue(tired.roster[index], 0)),
  }))).overall).not.toBe(team.ratings.overall)
})
