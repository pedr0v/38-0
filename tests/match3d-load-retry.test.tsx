// @vitest-environment jsdom
import './dom-setup'
import { useEffect } from 'react'
import { act, cleanup, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { MultiplayerBroadcast } from '../src/components/MultiplayerBroadcast'
import { MULTIPLAYER_VIEW_STORAGE_KEY } from '../src/components/LazyMatchPitchViewer'
import { setLang } from '../src/i18n'
import { broadcastProps, fixture } from './fixtures/multiplayer-3d/fixture'

type SceneProps = Parameters<typeof import('../src/components/MatchPitch3D').MatchPitch3D>[0]

const load = vi.hoisted(() => ({
  viewerFailures: 0,
  sceneFailures: 0,
  sceneFailure: null as SceneProps['onUnavailable'] extends (reason: infer R) => void ? R | null : never,
  viewerImports: 0,
  sceneImports: 0,
  track: vi.fn(),
}))
vi.mock('../src/match3d/flag', () => ({ match3dEnabled: () => true }))
vi.mock('../src/analytics', () => ({ trackPosthogEvent: load.track }))
vi.mock('../src/match3d/support', () => ({ isWebGLAvailable: () => true }))
// Each factory fails while its counter lasts: a network error on that chunk, then a good fetch.
vi.mock('../src/components/MatchPitchViewer', async (importOriginal) => {
  load.viewerImports++
  if (load.viewerFailures > 0) {
    load.viewerFailures--
    throw new Error('Failed to fetch dynamically imported module')
  }
  return importOriginal()
})
vi.mock('../src/components/MatchPitch3D', () => {
  load.sceneImports++
  if (load.sceneFailures > 0) {
    load.sceneFailures--
    throw new Error('Failed to fetch dynamically imported module')
  }
  return {
    MatchPitch3D: ({ onReady, onUnavailable }: SceneProps) => {
      useEffect(() => {
        if (load.sceneFailure) onUnavailable(load.sceneFailure)
        else onReady()
      }, [onReady, onUnavailable])
      return <canvas aria-label="Fixture pitch" />
    },
  }
})

const fallback = '3D unavailable. Continuing on radio.'
// What the web says when the viewer's or the scene's file failed to load.
const reloadHint = "Couldn't load the 3D. Reload the page after the match to try again."
const props = { ...broadcastProps, clock: 20, score: { home: 0, away: 0 } }
const playMatch = (id: string) => render(<MultiplayerBroadcast {...props} fixture={{ ...fixture, id }} />)

beforeEach(() => {
  setLang('en')
  localStorage.clear()
  localStorage.setItem(MULTIPLAYER_VIEW_STORAGE_KEY, '3d')
  load.track.mockClear()
  load.sceneFailure = null
  vi.spyOn(console, 'warn').mockImplementation(() => {})
})
afterEach(() => { cleanup(); vi.restoreAllMocks() })

// React keeps what a lazy component resolved to, and a module that loaded stays loaded, so one
// test walks the whole page: the viewer fails, then the scene, then both load.
it('imports the viewer, then the scene, again on the next match after a failed import, without a reload', async () => {
  load.viewerFailures = 1
  load.sceneFailures = 1
  const viewerFails = playMatch('first')
  expect(await screen.findByText(reloadHint)).toBeTruthy()
  // No entry script on this test page to compare with the served one.
  await waitFor(() => expect(load.track).toHaveBeenCalledExactlyOnceWith('match_3d_fallback', { mode: 'multiplayer', reason: 'viewer-load', load_cause: 'unknown' }))
  expect(load.sceneImports).toBe(0)
  viewerFails.unmount()

  load.track.mockClear()
  const sceneFails = playMatch('second')
  expect(await screen.findByText(reloadHint)).toBeTruthy()
  await waitFor(() => expect(load.track).toHaveBeenCalledExactlyOnceWith('match_3d_fallback', { mode: 'multiplayer', reason: 'scene-load', load_cause: 'unknown' }))
  expect(load.viewerImports).toBe(2)
  sceneFails.unmount()

  load.track.mockClear()
  playMatch('third')
  expect(await screen.findByLabelText('Fixture pitch')).toBeTruthy()
  expect(screen.getByRole('button', { name: '3D', pressed: true })).toBeTruthy()
  expect(screen.queryByText(fallback)).toBeNull()
  expect(load.sceneImports).toBe(2)
  expect(load.track).not.toHaveBeenCalled()
  // The failures never touched the saved choice.
  expect(localStorage.getItem(MULTIPLAYER_VIEW_STORAGE_KEY)).toBe('3d')
})

it.each(['renderer', 'context-lost'] as const)('keeps a %s failure to its own match', async (reason) => {
  load.sceneFailure = reason
  const failing = playMatch(`${reason}-first`)
  expect(await screen.findByText(fallback)).toBeTruthy()
  await waitFor(() => expect(load.track).toHaveBeenCalledExactlyOnceWith('match_3d_fallback', { mode: 'multiplayer', reason }))
  failing.unmount()

  load.sceneFailure = null
  playMatch(`${reason}-second`)
  await act(async () => vi.dynamicImportSettled())
  expect(await screen.findByLabelText('Fixture pitch')).toBeTruthy()
  expect(screen.getByRole('button', { name: '3D', pressed: true })).toBeTruthy()
  expect(screen.queryByText(/no WebGL/)).toBeNull()
  expect(localStorage.getItem(MULTIPLAYER_VIEW_STORAGE_KEY)).toBe('3d')
})
