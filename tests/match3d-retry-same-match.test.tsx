// @vitest-environment jsdom
// A failed 3D import is tried again on the next match and when the player picks 3D again, but never
// under a viewer that is already mounted (the follow-ups of #75's review).
//
// React keeps what a lazy component resolved to, and a module that loaded stays loaded for the rest
// of this file, so the viewer's module fails in the first test and loads only in the second.
import './dom-setup'
import { useEffect, type ComponentProps } from 'react'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { MultiplayerBroadcast } from '../src/components/MultiplayerBroadcast'
import { LazyMatchPitchViewer, MULTIPLAYER_VIEW_STORAGE_KEY } from '../src/components/LazyMatchPitchViewer'
import { retryFailedImports } from '../src/components/retryableLazy'
import { setLang } from '../src/i18n'
import { broadcastProps, fixture } from './fixtures/multiplayer-3d/fixture'

type SceneProps = Parameters<typeof import('../src/components/MatchPitch3D').MatchPitch3D>[0]

const load = vi.hoisted(() => ({
  viewerFailures: 0,
  // Holds the next viewer import until the test lets it go: a slow network.
  viewerGate: null as Promise<void> | null,
  viewerImports: 0,
  sceneImports: 0,
  track: vi.fn(),
}))
vi.mock('../src/match3d/flag', () => ({ match3dEnabled: () => true }))
vi.mock('../src/analytics', () => ({ trackPosthogEvent: load.track }))
vi.mock('../src/match3d/support', () => ({ isWebGLAvailable: () => true }))
vi.mock('../src/components/MatchPitchViewer', async (importOriginal) => {
  load.viewerImports++
  const gate = load.viewerGate
  load.viewerGate = null
  if (gate) await gate
  if (load.viewerFailures > 0) {
    load.viewerFailures--
    throw new Error('Failed to fetch dynamically imported module')
  }
  return importOriginal()
})
vi.mock('../src/components/MatchPitch3D', () => {
  load.sceneImports++
  return {
    MatchPitch3D: ({ onReady }: SceneProps) => {
      useEffect(() => onReady(), [onReady])
      return <canvas aria-label="Fixture pitch" />
    },
  }
})

const fallback = '3D unavailable. Continuing on radio.'
const viewerWarning = '[match-3d] Could not load the pitch viewer. Continuing on radio.'
const props = { ...broadcastProps, clock: 20, score: { home: 0, away: 0 } }
type ViewerProps = ComponentProps<typeof LazyMatchPitchViewer>
// The scene is a stand-in, so the viewer's scene props only have to type-check.
const viewerProps = { matchKey: 'pinned', canReplay: false } as Omit<ViewerProps, 'onUnavailable'>

let warn: ReturnType<typeof vi.spyOn>
beforeEach(() => {
  setLang('en')
  localStorage.clear()
  localStorage.setItem(MULTIPLAYER_VIEW_STORAGE_KEY, '3d')
  load.track.mockClear()
  load.viewerImports = 0
  warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
})
afterEach(() => { cleanup(); vi.restoreAllMocks() })

it('keeps the viewer a mount picked, even after a retry and a new render', async () => {
  load.viewerFailures = 1
  const onUnavailable = vi.fn()
  const view = render(<LazyMatchPitchViewer {...viewerProps} onUnavailable={onUnavailable} />)
  await waitFor(() => expect(onUnavailable).toHaveBeenCalledExactlyOnceWith('viewer-load'))
  expect(load.viewerImports).toBe(1)

  // Another match, or a 3D pick, lets the failed import try again while this viewer stays mounted.
  act(() => retryFailedImports())
  view.rerender(<LazyMatchPitchViewer {...viewerProps} onUnavailable={onUnavailable} />)
  await act(async () => vi.dynamicImportSettled())

  // The mount keeps its own viewer: no new import, and no viewer swapped in under it.
  expect(load.viewerImports).toBe(1)
  expect(screen.queryByLabelText('Fixture pitch')).toBeNull()
  expect(onUnavailable).toHaveBeenCalledOnce()
})

it('imports the viewer again when the player picks 3D after its import failed on radio, in the same match', async () => {
  let release!: () => void
  load.viewerGate = new Promise<void>((resolve) => { release = resolve })
  load.viewerFailures = 1
  render(<MultiplayerBroadcast {...props} fixture={{ ...fixture, id: 'same-match' }} />)
  // The saved 3D choice starts the viewer's import; it is still on the way.
  await waitFor(() => expect(load.viewerImports).toBe(1))

  // Back to radio before it arrives: the viewer unmounts, then its import fails.
  fireEvent.click(screen.getByRole('button', { name: 'Radio' }))
  await act(async () => {
    release()
    await vi.dynamicImportSettled()
  })
  await waitFor(() => expect(warn).toHaveBeenCalledWith(viewerWarning, expect.any(Error)))
  // Nothing was mounted to report it: the match is on radio by choice, not by a fallback.
  expect(screen.queryByText(fallback)).toBeNull()
  expect(load.track).not.toHaveBeenCalled()

  // 3D again, same match: the viewer is imported anew and the pitch opens.
  fireEvent.click(screen.getByRole('button', { name: '3D' }))
  expect(await screen.findByLabelText('Fixture pitch')).toBeTruthy()
  expect(load.viewerImports).toBe(2)
  expect(screen.getByRole('button', { name: '3D', pressed: true })).toBeTruthy()
  expect(screen.queryByText(fallback)).toBeNull()
  expect(load.track).not.toHaveBeenCalled()
})
