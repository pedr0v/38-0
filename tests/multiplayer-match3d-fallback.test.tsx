// @vitest-environment jsdom
import './dom-setup'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { MultiplayerBroadcast } from '../src/components/MultiplayerBroadcast'
import { broadcastProps } from './fixtures/multiplayer-3d/fixture'

const analytics = vi.hoisted(() => ({ fallback: vi.fn() }))
vi.mock('../src/match3d/flag', () => ({ match3dEnabled: () => true }))
vi.mock('../src/analytics', () => ({ trackPosthogEvent: analytics.fallback }))
vi.mock('../src/match3d/support', () => ({ isWebGLAvailable: () => true }))
vi.mock('../src/components/MatchPitch3D', () => { throw new Error('Synthetic scene import failure') })

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  analytics.fallback.mockClear()
  document.head.innerHTML = ''
})

it('leaves the radio and its score visible when the shared 3D scene import fails', async () => {
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
  render(<MultiplayerBroadcast {...broadcastProps} />)
  const button = screen.getByRole('button', { name: '3D' })
  await act(async () => vi.dynamicImportSettled())
  expect(warn).not.toHaveBeenCalled()
  fireEvent.click(button)
  expect(await screen.findByText("Couldn't load the 3D. Reload the page after the match to try again.")).toBeTruthy()
  // No entry script on this test page to compare with the served one.
  await waitFor(() => expect(analytics.fallback).toHaveBeenCalledExactlyOnceWith('match_3d_fallback', { mode: 'multiplayer', reason: 'scene-load', load_cause: 'unknown' }))
  expect(warn).toHaveBeenCalledWith(expect.stringContaining('Continuing on radio'), expect.any(Error))
  expect(screen.getByText('1 × 1')).toBeTruthy()
  expect(document.querySelector('.match-pitch-viewer')).toBeNull()
})

// A tab from before a deploy: its viewer asks for the scene file by the old name, which the new
// release no longer serves.
it('tells the web player to reload when the scene file is gone after a deploy', async () => {
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  document.head.innerHTML = '<script type="module" crossorigin src="/assets/index-running.js"></script>'
  const fetchMock = vi.fn().mockResolvedValue(new Response('<!doctype html><script type="module" src="/assets/index-next.js"></script>'))
  vi.stubGlobal('fetch', fetchMock)
  render(<MultiplayerBroadcast {...broadcastProps} />)
  fireEvent.click(screen.getByRole('button', { name: '3D' }))
  expect(await screen.findByText("Couldn't load the 3D. Reload the page after the match to try again.")).toBeTruthy()
  await waitFor(() => expect(analytics.fallback).toHaveBeenCalledExactlyOnceWith('match_3d_fallback', { mode: 'multiplayer', reason: 'scene-load', load_cause: 'release_replaced' }))
  expect(fetchMock).toHaveBeenCalledExactlyOnceWith('/', expect.objectContaining({ cache: 'no-store' }))
  expect(screen.getByText('1 × 1')).toBeTruthy()
})
