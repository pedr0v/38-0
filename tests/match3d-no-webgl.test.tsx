// @vitest-environment jsdom
import './dom-setup'
import { useEffect } from 'react'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { MultiplayerBroadcast } from '../src/components/MultiplayerBroadcast'
import { MatchPitchMode, MULTIPLAYER_VIEW_STORAGE_KEY } from '../src/components/LazyMatchPitchViewer'
import { forgetMissingWebGL } from '../src/match3d/missingWebGL'
import { setLang } from '../src/i18n'
import { broadcastProps, fixture } from './fixtures/multiplayer-3d/fixture'

const webgl = vi.hoisted(() => ({ available: vi.fn(() => false), track: vi.fn() }))
vi.mock('../src/match3d/flag', () => ({ match3dEnabled: () => true }))
vi.mock('../src/analytics', () => ({ trackPosthogEvent: webgl.track }))
vi.mock('../src/match3d/support', () => ({ isWebGLAvailable: webgl.available }))
vi.mock('../src/components/MatchPitch3D', () => ({ MatchPitch3D: () => <canvas aria-label="Fixture pitch" /> }))

const fallback = '3D unavailable. Continuing on radio.'
const note = '3D unavailable: this browser has no WebGL. Reload the page to try again.'
const props = { ...broadcastProps, clock: 20, score: { home: 0, away: 0 } }
const playMatch = (id: string) => render(<MultiplayerBroadcast {...props} fixture={{ ...fixture, id }} />)

beforeEach(() => {
  setLang('en')
  localStorage.clear()
  localStorage.setItem(MULTIPLAYER_VIEW_STORAGE_KEY, '3d')
  webgl.available.mockClear()
  webgl.track.mockClear()
  forgetMissingWebGL()
})
afterEach(cleanup)

it('opens later multiplayer matches on radio with 3D off and explained, reporting once per page load', async () => {
  const first = playMatch('first')
  expect(await screen.findByText(fallback)).toBeTruthy()
  await waitFor(() => expect(webgl.track).toHaveBeenCalledExactlyOnceWith('match_3d_fallback', { mode: 'multiplayer', reason: 'webgl-unavailable' }))
  first.unmount()

  for (const id of ['second', 'third']) {
    const match = playMatch(id)
    await act(async () => vi.dynamicImportSettled())
    expect(screen.getByRole('button', { name: 'Radio', pressed: true })).toBeTruthy()
    const threeD = screen.getByRole('button', { name: '3D', pressed: false }) as HTMLButtonElement
    expect(threeD.disabled).toBe(true)
    // A screen reader hears why the button is off, not only a dimmed control.
    expect(threeD.getAttribute('aria-describedby')).toBeTruthy()
    expect(document.getElementById(threeD.getAttribute('aria-describedby')!)?.textContent).toBe(note)
    fireEvent.click(threeD)
    expect(screen.queryByText(fallback)).toBeNull()
    expect(screen.queryByLabelText('Fixture pitch')).toBeNull()
    match.unmount()
  }

  expect(webgl.available).toHaveBeenCalledOnce()
  expect(webgl.track).toHaveBeenCalledOnce()
  // The saved choice stays 3D: a browser with WebGL, or a reload, gets it back.
  expect(localStorage.getItem(MULTIPLAYER_VIEW_STORAGE_KEY)).toBe('3d')
})

it('keeps a solo match off 3D for the rest of the page once WebGL is missing', async () => {
  const first = render(<MatchPitchMode mode="campaign">{onUnavailable => <Probe onUnavailable={onUnavailable} />}</MatchPitchMode>)
  fireEvent.click(screen.getByRole('button', { name: '3D' }))
  expect(await screen.findByText(fallback)).toBeTruthy()
  first.unmount()

  render(<MatchPitchMode mode="campaign">{() => <canvas aria-label="Fixture pitch" />}</MatchPitchMode>)
  expect((screen.getByRole('button', { name: '3D' }) as HTMLButtonElement).disabled).toBe(true)
  expect(screen.getByText(note)).toBeTruthy()
  expect(webgl.track).toHaveBeenCalledExactlyOnceWith('match_3d_fallback', { mode: 'campaign', reason: 'webgl-unavailable' })
})

it('checks WebGL again after a reload', async () => {
  const first = playMatch('before-reload')
  expect(await screen.findByText(fallback)).toBeTruthy()
  first.unmount()

  forgetMissingWebGL()
  webgl.available.mockReturnValueOnce(true)
  playMatch('after-reload')
  expect(await screen.findByLabelText('Fixture pitch')).toBeTruthy()
  expect(screen.getByRole('button', { name: '3D', pressed: true })).toBeTruthy()
  expect(screen.queryByText(note)).toBeNull()
})

function Probe({ onUnavailable }: { onUnavailable: (reason: 'webgl-unavailable') => void }) {
  useEffect(() => onUnavailable('webgl-unavailable'), [onUnavailable])
  return null
}
