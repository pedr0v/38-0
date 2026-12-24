// @vitest-environment jsdom
import './dom-setup'
import { useEffect } from 'react'
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { createDailyChallengeTrace } from '../src/dailyLeaderboard'
import { setLang } from '../src/i18n'
import { ANALYTICS_OPT_OUT_KEY } from '../src/posthogCommon'
import { REMOTE_FLAGS_OVERRIDE_KEY, resetRemoteFlagsForTests } from '../src/remoteFlags'
import { MULTIPLAYER_VIEW_STORAGE_KEY } from '../src/components/LazyMatchPitchViewer'
import { Season } from '../src/screens/Season'
import { FORMATIONS } from '../src/engine/formations'
import { mulberry32 } from '../src/engine/rng'
import { seasonFixtureCompetition } from '../src/engine/season'
import { autoPickLineup, lineupToXI, type RosterPlayer } from '../src/engine/roster'
import { buildSeasonFromConfig, buildUserTeam } from '../src/engine/dailyReplay'
import type { SegmentResult } from '../src/engine/liveMatch'
import type { GameConfig } from '../src/screens/Home'
import { POOLS } from './harness'

const flags = vi.hoisted(() => ({ enabled: true as boolean | undefined, neutral: false, bookedPlayer: null as string | null, sentOffIdx: undefined as number | undefined, kickOffDraw: null as SegmentResult | null }))
const club = vi.hoisted(() => ({
  patron: false,
  rpcPatron: true,
  fetchProfile: vi.fn(async () => ({ isOwner: true, isPatron: club.rpcPatron, identity: { kit: 'halves', kitPrimary: '#ffab21', kitSecondary: '#432400' } })),
  kits: vi.fn(),
  viewer: vi.fn(),
}))
vi.mock('../src/authContext', async (original) => {
  const auth = await original<typeof import('../src/authContext')>()
  return { ...auth, useAuth: () => ({ ...auth.useAuth(), patron: club.patron, isRegistered: club.patron, userId: club.patron ? 'test-kit-owner' : null }) }
})
vi.mock('../src/engine/season', async (original) => {
  const season = await original<typeof import('../src/engine/season')>()
  return {
    ...season,
    neutralVenueForMatchLabel: (...args: Parameters<typeof season.neutralVenueForMatchLabel>) => flags.neutral || season.neutralVenueForMatchLabel(...args),
    playSeasonRound: (...args: Parameters<typeof season.playSeasonRound>) => {
      const match = season.playSeasonRound(...args)
      if (match && flags.bookedPlayer) {
        match.events = []
        match.incidents = [{ minute: 2, icon: '🟨', text: `${flags.bookedPlayer} booked`, team: 'user' }]
      }
      return match
    },
  }
})
// A manager's club match is simulated in segments, with the cards drawn from the roster.
vi.mock('../src/engine/liveMatch', async (original) => {
  const live = await original<typeof import('../src/engine/liveMatch')>()
  return {
    ...live,
    simulateSegment: (...args: Parameters<typeof live.simulateSegment>) => {
      const segment = live.simulateSegment(...args)
      if (flags.kickOffDraw) return args[5] === 0 ? flags.kickOffDraw : { goals: [], incidents: [] }
      return flags.sentOffIdx === undefined ? segment : { ...segment, goals: [], incidents: [] }
    },
  }
})
vi.mock('../src/engine/roster', async (original) => {
  const roster = await original<typeof import('../src/engine/roster')>()
  return {
    ...roster,
    generateMatchIncidents: (...args: Parameters<typeof roster.generateMatchIncidents>) => {
      const incidents = roster.generateMatchIncidents(...args)
      if (flags.kickOffDraw) return []
      return flags.sentOffIdx === undefined ? incidents : [{ minute: 2, icon: '🟥', text: 'Sent off', sentOffIdx: flags.sentOffIdx }]
    },
  }
})
vi.mock('../src/clubProfile', () => ({ fetchClubProfile: club.fetchProfile }))
vi.mock('../src/match3d/flag', async (original) => {
  const { match3dEnabled } = await original<typeof import('../src/match3d/flag')>()
  return { match3dEnabled: () => flags.enabled ?? match3dEnabled() }
})
beforeEach(() => {
  localStorage.clear()
  flags.enabled = true
  flags.neutral = false
  flags.bookedPlayer = null
  flags.sentOffIdx = undefined
  flags.kickOffDraw = null
  club.viewer.mockClear()
  club.patron = false
  club.rpcPatron = true
  club.kits.mockClear()
  club.fetchProfile.mockClear()
})
vi.mock('../src/components/MatchPitchViewer', () => ({
  MatchPitchViewer: (props: Parameters<typeof import('../src/components/MatchPitchViewer')['MatchPitchViewer']>[0]) => {
    const { matchKey, onStatusChange } = props
    club.kits(props.kits)
    club.viewer(props)
    useEffect(() => {
      onStatusChange?.({ matchKey, replaying: false })
      return () => onStatusChange?.(null)
    }, [matchKey, onStatusChange])
    return <div data-testid="viewer">Viewer mounted</div>
  },
}))

afterEach(async () => {
  await vi.dynamicImportSettled()
  vi.unstubAllEnvs()
  resetRemoteFlagsForTests()
})

function start(options: Partial<GameConfig> = {}, away = false, worldCup = false) {
  setLang('en')
  const pool = POOLS.english()
  const roster: RosterPlayer[] = pool.slice(0, 2).flatMap((squad) => squad.players.slice(0, 13).map((player) => ({
    name: `${player.name} ${squad.year}`, pos: [...player.pos], overall: player.overall,
    club: squad.club, year: squad.year, squadId: squad.id,
    yellowCards: 0, suspendedGames: 0, injuredGames: 0, fatigue: 0,
  })))
  const formation = FORMATIONS.find((item) => item.id === '4-3-3')!
  const lineup = autoPickLineup(roster, formation)
  const xi = lineupToXI(roster, lineup, formation)
  const config: GameConfig = { league: 'english', mode: 'roundRobin', formationId: formation.id, style: 'balanced', teamName: 'Test FC', encyclopedia: false, manager: true, stars: false, seed: 77, ...options }
  const dailyTrace = config.daily ? createDailyChallengeTrace({ formationId: formation.id, style: config.style }) : undefined
  const drawRng = mulberry32(77)
  const { season, liveRng } = buildSeasonFromConfig(config, buildUserTeam(config, xi), xi, drawRng, dailyTrace, { pool: () => pool })
  const rng = config.daily ? liveRng! : drawRng
  season.teams[season.userIndex].colors = { primary: '#000000', secondary: '#ffffff' }
  // Keep the fixture independent of which league opponent appears in round one.
  season.teams.forEach((team, index) => { if (index !== season.userIndex) team.id = '2026-man-city' })
  if (away) {
    const fixture = season.fixtures[0].find(item => item.home === season.userIndex || item.away === season.userIndex)!
    if (fixture.home === season.userIndex) [fixture.home, fixture.away] = [fixture.away, fixture.home]
  }
  const nationalFormation = FORMATIONS.find((item) => item.id === '3-5-2')!
  const nationalRoster: RosterPlayer[] = roster.map((player) => ({ ...player, name: `${player.name} (national)` }))
  const nationalXI = lineupToXI(nationalRoster, autoPickLineup(nationalRoster, nationalFormation), nationalFormation)
  if (worldCup) {
    season.round = season.seasonSchedule!.findIndex((fixture) => seasonFixtureCompetition(fixture.label, season.league) === 'worldCup')
    Object.assign(season, { worldCupDraftDone: true, worldCupXI: nationalXI, worldCupTeam: { ...season.teams[season.userIndex], name: 'Brazil' } })
  }
  const onChange = vi.fn()
  const view = render(<Season season={season} config={config} picks={[]} teamName="Test FC" encyclopedia={false}
    manager={config.manager ? { roster, style: 'balanced', initialFormationId: formation.id } : undefined} initialLineup={lineup}
    dailyTrace={dailyTrace} rng={rng} onChange={onChange} onHome={() => {}} onRematch={() => {}} />)
  fireEvent.click(view.container.querySelector<HTMLButtonElement>('.season-actions .play-primary')!)
  return { ...view, season, rng, onChange, dailyTrace, lineup, clubXI: xi, nationalXI }
}

async function choosePitch() {
  expect(screen.getByRole('button', { name: 'Radio', pressed: true })).toBeTruthy()
  expect(screen.queryByTestId('viewer')).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: '3D' }))
  return screen.findByTestId('viewer')
}

it('mounts the opted-in viewer during a real Manager Season broadcast', async () => {
  start()
  expect(await choosePitch()).toBeTruthy()
  expect(club.kits).toHaveBeenLastCalledWith([
    expect.objectContaining({ kitPrimary: '#000000' }),
    { kit: 'sash', kitPrimary: '#6cabdd', kitSecondary: '#ffffff', shorts: '#ffffff', socks: '#6cabdd' },
  ])
  expect(club.fetchProfile).not.toHaveBeenCalled()
})

it('passes a signed-in Patron’s full custom kit into the live viewer', async () => {
  club.patron = true
  start()
  expect(await choosePitch()).toBeTruthy()
  await waitFor(() => expect(club.kits).toHaveBeenLastCalledWith([
    { kit: 'halves', kitPrimary: '#ffab21', kitSecondary: '#432400', shorts: '#ffab21', socks: '#ffab21' },
    expect.anything(),
  ]))
  expect(club.fetchProfile).toHaveBeenCalledWith(null)
})

it('keeps the fixture kit when the RPC reports an expired Patron', async () => {
  club.patron = true
  club.rpcPatron = false
  start()
  expect(await choosePitch()).toBeTruthy()
  await waitFor(() => expect(club.fetchProfile).toHaveBeenCalledWith(null))
  await vi.dynamicImportSettled()
  expect(club.kits).toHaveBeenLastCalledWith([expect.objectContaining({ kitPrimary: '#000000' }), expect.anything()])
})

it('keeps the real home strip on the host at a neutral venue while putting the user on the left', async () => {
  flags.neutral = true
  start({}, true)
  expect(await choosePitch()).toBeTruthy()
  expect(club.viewer).toHaveBeenLastCalledWith(expect.objectContaining({ home: true, leftName: 'Test FC' }))
  expect(club.kits).toHaveBeenLastCalledWith([
    expect.objectContaining({ kitPrimary: '#000000' }),
    expect.objectContaining({ kit: 'sash', kitPrimary: '#6cabdd' }),
  ])
})

it.each<Partial<GameConfig>>([{ practice: true }, { manager: false }])('offers 3D in a solo run with %j', async (config) => {
  start(config)
  expect(await choosePitch()).toBeTruthy()
})

it.each<Partial<GameConfig>>([
  { daily: 321, manager: false },
  { practice: true },
  { manager: false },
  { manager: true },
])('opens a solo match on radio after Multiplayer saved 3D with %j', async (config) => {
  localStorage.setItem(MULTIPLAYER_VIEW_STORAGE_KEY, '3d')
  start(config)
  expect(await choosePitch()).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: 'Radio' }))
  // Solo choices never touch the Multiplayer preference.
  expect(localStorage.getItem(MULTIPLAYER_VIEW_STORAGE_KEY)).toBe('3d')
})

it('plays the same seeded Daily matches when finishing in 3D or staying on radio', async () => {
  async function play(withPitch: boolean) {
    localStorage.clear()
    const view = start({ daily: 321, manager: false })
    if (withPitch) {
      await choosePitch()
      expect(club.viewer).toHaveBeenLastCalledWith(expect.objectContaining({ matchKey: expect.stringMatching(/^fan:/) }))
    }
    fireEvent.click(screen.getByRole('button', { name: /skip to the end/i }))
    expect(screen.queryByTestId('viewer')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Play round 2' }))
    if (withPitch) {
      await choosePitch()
      fireEvent.click(screen.getByRole('button', { name: 'Radio' }))
      expect(screen.queryByTestId('viewer')).toBeNull()
    }
    const result = {
      history: structuredClone(view.season.history),
      table: structuredClone(view.season.table),
      nextRandom: view.rng(),
      trace: view.dailyTrace,
    }
    expect(result.history).toHaveLength(2)
    expect(result.history.some(match => match.events.length > 0)).toBe(true)
    act(() => view.unmount())
    return result
  }
  flags.enabled = true
  const withPitch = await play(true)
  flags.enabled = false
  expect(await play(false)).toEqual(withPitch)
})

it.each([{ manager: true }, { manager: false }])('puts the national team on the pitch in a World Cup match with %j', async (config) => {
  const { clubXI, nationalXI } = start({ ...config, mode: 'season' }, false, true)
  await choosePitch()
  const names = nationalXI.map((player) => player.name)
  expect(names).not.toEqual(clubXI.map((player) => player.name))
  expect(club.viewer).toHaveBeenLastCalledWith(expect.objectContaining({ leftName: 'Brazil', userPlayerNames: names, formationId: '3-5-2' }))
})

it.each([{ manager: true }, { manager: false }])('keeps the club on the pitch in a club match of a long season with %j', async (config) => {
  const { clubXI } = start({ ...config, mode: 'season' })
  await choosePitch()
  expect(club.viewer).toHaveBeenLastCalledWith(expect.objectContaining({
    leftName: 'Test FC', userPlayerNames: clubXI.map((player) => player.name), formationId: '4-3-3',
  }))
})

it.each([
  { manager: true, worldCup: true },
  { manager: false, worldCup: true },
  { manager: false, worldCup: false },
  // The incident names the player only by the index in the roster.
  { manager: true, worldCup: false },
])('gives a foul to the player who is on the pitch with %j', async ({ manager, worldCup }) => {
  const slot = 6
  // The seeded XI does not depend on the match, so a first run tells who plays in the slot.
  const probe = start({ manager, mode: 'season' }, false, worldCup)
  const playerName = (worldCup ? probe.nationalXI : probe.clubXI)[slot].name
  act(() => probe.unmount())
  const byRoster = manager && !worldCup
  if (byRoster) flags.sentOffIdx = probe.lineup[slot]!
  else flags.bookedPlayer = playerName
  start({ manager, mode: 'season' }, false, worldCup)
  await choosePitch()
  expect(club.viewer).toHaveBeenLastCalledWith(expect.objectContaining({
    nextFoul: expect.objectContaining({ playerName, slotIndex: slot, card: byRoster ? 'red' : 'yellow' }),
  }))
})

// The line-up the manager reads in the pause panel: one name per slot, none in the slot of a player sent off.
const shownLineup = (view: { container: HTMLElement }) => [...view.container.querySelectorAll('.pause-panel .slot-row .slot-name')]
  .map((name) => name.classList.contains('empty') ? undefined : name.textContent)
const lastPitch = () => club.viewer.mock.lastCall![0] as Parameters<typeof import('../src/components/MatchPitchViewer')['MatchPitchViewer']>[0]

it('names the players of the current line-up and formation in a manager club match', async () => {
  const view = start({ mode: 'season' })
  await choosePitch()
  const drafted = view.clubXI.map((player) => player.name)
  fireEvent.click(screen.getByRole('button', { name: /Take a break/ }))
  expect(shownLineup(view)).toEqual(drafted)

  fireEvent.click(screen.getByRole('button', { name: '4-4-2' }))
  const reshaped = shownLineup(view)
  expect(reshaped).not.toEqual(drafted)
  expect(lastPitch()).toMatchObject({ formationId: '4-4-2', userPlayerNames: reshaped })

  const slot = 9
  fireEvent.click(view.container.querySelectorAll('.pause-panel .slot-row')[slot])
  const substitute = [...document.querySelectorAll('.choice-list .slot-btn')].find((row) => !row.querySelector('.already-on'))!
  const substituteName = substitute.querySelector('.slot-name')!.textContent!
  expect(drafted).not.toContain(substituteName)
  fireEvent.click(substitute)
  const substituted = reshaped.map((name, index) => index === slot ? substituteName : name)
  expect(shownLineup(view)).toEqual(substituted)
  expect(lastPitch().userPlayerNames).toEqual(substituted)
})

it('gives the pitch a new list of events only when a change draws the rest of the match again', async () => {
  start({ mode: 'season' })
  await choosePitch()
  const drawn = lastPitch().events
  expect(drawn).toBeTruthy()
  const breakAnd = (change?: () => void) => {
    fireEvent.click(screen.getByRole('button', { name: /Take a break/ }))
    change?.()
    expect(lastPitch().events).toBe(drawn)
    fireEvent.click(screen.getByRole('button', { name: /Play on/ }))
  }
  breakAnd()
  expect(lastPitch()).toMatchObject({ paused: false })
  expect(lastPitch().events).toBe(drawn)
  breakAnd(() => fireEvent.click(screen.getByRole('button', { name: '4-4-2' })))
  expect(lastPitch()).toMatchObject({ paused: false })
  expect(lastPitch().events).not.toBe(drawn)
})

it.each([
  { team: 'opp', kick: 'scored', shown: true },
  { team: 'user', kick: 'missed', shown: true },
  { team: 'opp', kick: 'scored', shown: false },
] as const)('keeps a penalty through a change only once its banner was shown ($team, $kick, shown: $shown)', async ({ team, kick, shown }) => {
  const call = { minute: 3, icon: '⚪', text: 'Penalty called', team, penalty: 'call', taker: 'Taker' } as const
  const result = { minute: 4, icon: kick === 'scored' ? '⚽' : '🧤', text: 'Penalty taken', team, penalty: kick, taker: 'Taker' } as const
  const goal = { minute: 4, team, scorer: 'Taker', penalty: true } as const
  flags.kickOffDraw = { goals: kick === 'scored' ? [goal] : [], incidents: [call, result] }
  const view = start({ mode: 'season' })
  await choosePitch()
  await waitFor(() => expect(lastPitch().nextPenalty?.ready).toBe(true), { timeout: 5000 })
  expect(lastPitch()).toMatchObject({ clock: 2, nextPenalty: { incident: call } })
  if (shown) act(() => lastPitch().onPenaltyCalled?.(call))
  fireEvent.click(screen.getByRole('button', { name: /Take a break/ }))
  fireEvent.click(screen.getByRole('button', { name: '4-4-2' }))
  fireEvent.click(screen.getByRole('button', { name: /Play on/ }))
  if (!shown) {
    expect(lastPitch()).toMatchObject({ events: [], incidents: [], nextPenalty: null, nextGoal: null })
    return
  }
  expect(lastPitch().incidents).toHaveLength(2)
  expect(lastPitch().nextPenalty?.incident).toBe(call)
  await waitFor(() => expect(lastPitch().nextPenalty?.ready).toBe(true), { timeout: 5000 })
  act(() => lastPitch().onPenalty?.(lastPitch().nextPenalty!))
  if (kick === 'scored') {
    await waitFor(() => expect(lastPitch().nextGoal?.ready).toBe(true), { timeout: 5000 })
    expect(lastPitch().nextGoal?.event).toBe(goal)
    act(() => lastPitch().onGoal?.(lastPitch().nextGoal!))
  } else {
    await waitFor(() => expect(lastPitch().nextPenalty).toMatchObject({ kind: 'missed', ready: true }), { timeout: 5000 })
    expect(lastPitch().nextPenalty?.incident).toBe(result)
    act(() => lastPitch().onPenalty?.(lastPitch().nextPenalty!))
  }
  await waitFor(() => expect(lastPitch().clock).toBeGreaterThan(4), { timeout: 8000 })
  const text = view.container.textContent!
  expect(text.split('Penalty called')).toHaveLength(2)
  expect(text.split('Penalty taken')).toHaveLength(2)
  const goals = view.container.querySelector('.scoreline .score')!.textContent!.split(' × ').map(Number)
  expect(goals[0] + goals[1]).toBe(kick === 'scored' ? 1 : 0)
}, 20_000)

it('leaves the slot of a player sent off without a name and the others in place', async () => {
  const slot = 6
  const probe = start({ mode: 'season' })
  act(() => probe.unmount())
  flags.sentOffIdx = probe.lineup[slot]!
  const view = start({ mode: 'season' })
  await choosePitch()
  await waitFor(() => expect(lastPitch().nextFoul?.ready).toBe(true), { timeout: 5000 })
  act(() => lastPitch().onFoul?.(lastPitch().nextFoul!))
  await waitFor(() => expect(shownLineup(view)).toHaveLength(11), { timeout: 5000 })
  const names = view.clubXI.map((player, index) => index === slot ? undefined : player.name)
  expect(shownLineup(view)).toEqual(names)
  expect(lastPitch().userPlayerNames).toEqual(names)
})

it('keeps the viewer absent when its independent flag is off', async () => {
  flags.enabled = false
  start()
  await vi.dynamicImportSettled()
  expect(screen.queryByTestId('viewer')).toBeNull()
  expect(screen.queryByRole('button', { name: '3D' })).toBeNull()
})

it('keeps the production Manager viewer absent with opt-out and a positive QA override', async () => {
  flags.enabled = undefined
  vi.stubEnv('DEV', false)
  localStorage.setItem(ANALYTICS_OPT_OUT_KEY, '1')
  localStorage.setItem(REMOTE_FLAGS_OVERRIDE_KEY, JSON.stringify({ match_3d: true }))

  start()

  await vi.dynamicImportSettled()
  expect(screen.queryByRole('button', { name: '3D' })).toBeNull()
  expect(club.viewer).not.toHaveBeenCalled()
})
