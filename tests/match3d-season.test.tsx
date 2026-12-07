// @vitest-environment jsdom
import './dom-setup'
import { useEffect } from 'react'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { setLang } from '../src/i18n'
import { Season } from '../src/screens/Season'
import { FORMATIONS } from '../src/engine/formations'
import { mulberry32 } from '../src/engine/rng'
import { autoPickLineup, lineupToXI, type RosterPlayer } from '../src/engine/roster'
import { buildSeasonFromConfig, buildUserTeam } from '../src/engine/dailyReplay'
import type { GameConfig } from '../src/screens/Home'
import { POOLS } from './harness'

const flags = vi.hoisted(() => ({ enabled: true, neutral: false }))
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
  return { ...season, neutralVenueForMatchLabel: (...args: Parameters<typeof season.neutralVenueForMatchLabel>) => flags.neutral || season.neutralVenueForMatchLabel(...args) }
})
vi.mock('../src/clubProfile', () => ({ fetchClubProfile: club.fetchProfile }))
vi.mock('../src/match3d/flag', () => ({ get MATCH_3D_ENABLED() { return flags.enabled } }))
beforeEach(() => {
  flags.enabled = true
  flags.neutral = false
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
      onStatusChange({ matchKey, replaying: false })
      return () => onStatusChange(null)
    }, [matchKey, onStatusChange])
    return <div data-testid="viewer">Viewer mounted</div>
  },
}))

afterEach(async () => { await vi.dynamicImportSettled() })

function start(practice = false, away = false) {
  setLang('en')
  localStorage.clear()
  const pool = POOLS.english()
  const roster: RosterPlayer[] = pool.slice(0, 2).flatMap((squad) => squad.players.slice(0, 13).map((player) => ({
    name: `${player.name} ${squad.year}`, pos: [...player.pos], overall: player.overall,
    club: squad.club, year: squad.year, squadId: squad.id,
    yellowCards: 0, suspendedGames: 0, injuredGames: 0, fatigue: 0,
  })))
  const formation = FORMATIONS.find((item) => item.id === '4-3-3')!
  const lineup = autoPickLineup(roster, formation)
  const xi = lineupToXI(roster, lineup, formation)
  const config: GameConfig = { league: 'english', mode: 'roundRobin', formationId: formation.id, style: 'balanced', teamName: 'Test FC', encyclopedia: false, manager: true, stars: false, seed: 77, ...(practice ? { practice: true } : {}) }
  const rng = mulberry32(77)
  const { season } = buildSeasonFromConfig(config, buildUserTeam(config, xi), xi, rng, null, { pool: () => pool })
  season.teams[season.userIndex].colors = { primary: '#000000', secondary: '#ffffff' }
  // Keep the fixture independent of which league opponent appears in round one.
  season.teams.forEach((team, index) => { if (index !== season.userIndex) team.id = '2026-man-city' })
  if (away) {
    const fixture = season.fixtures[0].find(item => item.home === season.userIndex || item.away === season.userIndex)!
    if (fixture.home === season.userIndex) [fixture.home, fixture.away] = [fixture.away, fixture.home]
  }
  render(<Season season={season} config={config} picks={[]} teamName="Test FC" encyclopedia={false}
    manager={{ roster, style: 'balanced', initialFormationId: formation.id }} initialLineup={lineup}
    rng={rng} onChange={() => {}} onHome={() => {}} onRematch={() => {}} />)
  fireEvent.click(screen.getByRole('button', { name: 'Play round 1' }))
}

it('mounts the opted-in viewer during a real Manager Season broadcast', async () => {
  start()
  expect(await screen.findByTestId('viewer')).toBeTruthy()
  expect(club.kits).toHaveBeenLastCalledWith([
    expect.objectContaining({ kitPrimary: '#000000' }),
    { kit: 'sash', kitPrimary: '#6cabdd', kitSecondary: '#ffffff', shorts: '#ffffff', socks: '#6cabdd' },
  ])
  expect(club.fetchProfile).not.toHaveBeenCalled()
})

it('passes a signed-in Patron’s full custom kit into the live viewer', async () => {
  club.patron = true
  start()
  expect(await screen.findByTestId('viewer')).toBeTruthy()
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
  expect(await screen.findByTestId('viewer')).toBeTruthy()
  await waitFor(() => expect(club.fetchProfile).toHaveBeenCalledWith(null))
  await vi.dynamicImportSettled()
  expect(club.kits).toHaveBeenLastCalledWith([expect.objectContaining({ kitPrimary: '#000000' }), expect.anything()])
})

it('keeps the real home strip on the host at a neutral venue while putting the user on the left', async () => {
  flags.neutral = true
  start(false, true)
  expect(await screen.findByTestId('viewer')).toBeTruthy()
  expect(club.viewer).toHaveBeenLastCalledWith(expect.objectContaining({ home: true, leftName: 'Test FC' }))
  expect(club.kits).toHaveBeenLastCalledWith([
    expect.objectContaining({ kitPrimary: '#000000' }),
    expect.objectContaining({ kit: 'sash', kitPrimary: '#6cabdd' }),
  ])
})

it('keeps practice matches on radio even with the 3D flag enabled', async () => {
  start(true)
  await vi.dynamicImportSettled()
  expect(screen.queryByTestId('viewer')).toBeNull()
})

it('keeps the viewer absent when its independent flag is off', async () => {
  flags.enabled = false
  start()
  await vi.dynamicImportSettled()
  expect(screen.queryByTestId('viewer')).toBeNull()
})
