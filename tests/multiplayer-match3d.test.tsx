// @vitest-environment jsdom
import './dom-setup'
import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { MultiplayerBroadcast } from '../src/components/MultiplayerBroadcast'
import { setLang } from '../src/i18n'
import { broadcastProps as base, fixture, green, white } from './fixtures/multiplayer-3d/fixture'

const renderer = vi.hoisted(() => ({ enabled: false, available: true, loaded: vi.fn(), props: vi.fn() }))
vi.mock('../src/match3d/flag', () => ({ get MATCH_3D_ENABLED() { return renderer.enabled } }))
vi.mock('../src/match3d/support', () => ({ isWebGLAvailable: () => renderer.available }))
vi.mock('../src/components/MatchPitch3D', () => {
  renderer.loaded()
  return {
    MatchPitch3D: (props: Parameters<typeof import('../src/components/MatchPitch3D').MatchPitch3D>[0]) => {
      renderer.props(props)
      return <canvas aria-label="Fixture pitch" />
    },
  }
})

beforeEach(() => {
  setLang('en')
  renderer.enabled = false
  renderer.available = true
  renderer.props.mockClear()
})
afterEach(cleanup)

it('keeps the radio on without importing the 3D scene when the gate is off', async () => {
  render(<MultiplayerBroadcast {...base} />)
  await vi.dynamicImportSettled()
  expect(screen.getByText('1 × 1')).toBeTruthy()
  expect(screen.queryByLabelText('Fixture pitch')).toBeNull()
  expect(renderer.loaded).not.toHaveBeenCalled()
})

it('renders the extra-time score and shootout clock from the radio fixture', async () => {
  renderer.enabled = true
  const view = render(<MultiplayerBroadcast {...base} />)
  await screen.findByLabelText('Fixture pitch')
  expect(view.container.querySelector('.round-label .mono')?.textContent).toBe('101′')
  expect(renderer.props).toHaveBeenLastCalledWith(expect.objectContaining({
    clock: 101, clockLabel: '101′', leftGoals: 1, rightGoals: 1, matchEnd: 120,
    nextGoal: expect.objectContaining({ ready: true, event: { minute: 101, team: 'opp', scorer: 'Sam' } }),
  }))
  view.rerender(<MultiplayerBroadcast {...base} clock={124} clockLabel="PENALTIES" shownKicks={1} penaltyScore={{ home: 1, away: 0 }} />)
  expect(screen.getByText('PENALTIES')).toBeTruthy()
  expect(renderer.props).toHaveBeenLastCalledWith(expect.objectContaining({
    clock: 120, clockLabel: 'PENALTIES', leftGoals: 1, rightGoals: 1, matchEnd: 120,
  }))
})

it.each([
  { homePatron: false, awayPatron: false, home: '#00ff00', away: '#ffffff', homePattern: 'plain', awayPattern: 'plain' },
  { homePatron: true, awayPatron: false, home: '#ffffff', away: '#182131', homePattern: 'stripes', awayPattern: 'plain' },
  { homePatron: false, awayPatron: true, home: '#ffffff', away: '#00ff00', homePattern: 'plain', awayPattern: 'sash' },
  { homePatron: true, awayPatron: true, home: '#ffffff', away: '#00ff00', homePattern: 'stripes', awayPattern: 'sash' },
])('draws the home and away strips with Patrono flags $homePatron/$awayPatron', async ({ homePatron, awayPatron, home, away, homePattern, awayPattern }) => {
  renderer.enabled = true
  render(<MultiplayerBroadcast {...base} homeIdentity={white} awayIdentity={green} homePatron={homePatron} awayPatron={awayPatron} />)
  await screen.findByLabelText('Fixture pitch')
  expect(renderer.props).toHaveBeenLastCalledWith(expect.objectContaining({
    kits: [
      expect.objectContaining({ kit: homePattern, kitPrimary: home, shorts: home, socks: home }),
      expect.objectContaining({ kit: awayPattern, kitPrimary: away, shorts: away, socks: away }),
    ],
  }))
})

it('keeps the same radio and fixture state when the scene is on or WebGL is unavailable', async () => {
  const round = { fixtures: [fixture], roundNumber: 1, status: 'live' }
  const before = structuredClone(round)
  const view = render(<MultiplayerBroadcast {...base} fixture={round.fixtures[0]} />)
  const radio = () => [...view.container.querySelectorAll('.broadcast-pitch, .broadcast-progress, .commentary')].map(element => element.outerHTML)
  const original = radio()
  renderer.enabled = true
  view.rerender(<MultiplayerBroadcast {...base} fixture={round.fixtures[0]} />)
  await screen.findByLabelText('Fixture pitch')
  expect(radio()).toEqual(original)
  view.unmount()

  renderer.available = false
  render(<MultiplayerBroadcast {...base} fixture={round.fixtures[0]} />)
  expect(screen.getByText('1 × 1')).toBeTruthy()
  expect(screen.queryByLabelText('Fixture pitch')).toBeNull()
  expect(round).toEqual(before)
})
