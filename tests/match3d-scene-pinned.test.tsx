// @vitest-environment jsdom
// A mounted viewer keeps the scene it picked: a retry of failed imports (the next match, or a 3D
// pick) never swaps a scene in under it (a follow-up of #75's review). Its own file, because a
// module that loaded stays loaded.
import './dom-setup'
import { useEffect, type ComponentProps } from 'react'
import { act, cleanup, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { MatchPitchViewer } from '../src/components/MatchPitchViewer'
import { retryFailedImports } from '../src/components/retryableLazy'

type SceneProps = Parameters<typeof import('../src/components/MatchPitch3D').MatchPitch3D>[0]

const load = vi.hoisted(() => ({ sceneFailures: 1, sceneImports: 0 }))
vi.mock('../src/match3d/support', () => ({ isWebGLAvailable: () => true }))
vi.mock('../src/components/MatchPitch3D', () => {
  load.sceneImports++
  if (load.sceneFailures > 0) {
    load.sceneFailures--
    throw new Error('Failed to fetch dynamically imported module')
  }
  return {
    MatchPitch3D: ({ onReady }: SceneProps) => {
      useEffect(() => onReady(), [onReady])
      return <canvas aria-label="Fixture pitch" />
    },
  }
})

// The scene is a stand-in, so its props only have to type-check.
const viewerProps = { matchKey: 'pinned', canReplay: false } as Omit<ComponentProps<typeof MatchPitchViewer>, 'onUnavailable'>

beforeEach(() => { vi.spyOn(console, 'warn').mockImplementation(() => {}) })
afterEach(() => { cleanup(); vi.restoreAllMocks() })

it('keeps the scene a viewer picked, even after a retry and a new render', async () => {
  const onUnavailable = vi.fn()
  const view = render(<MatchPitchViewer {...viewerProps} onUnavailable={onUnavailable} />)
  await waitFor(() => expect(onUnavailable).toHaveBeenCalledExactlyOnceWith('scene-load'))
  expect(load.sceneImports).toBe(1)

  act(() => retryFailedImports())
  view.rerender(<MatchPitchViewer {...viewerProps} onUnavailable={onUnavailable} />)
  await act(async () => vi.dynamicImportSettled())

  expect(load.sceneImports).toBe(1)
  expect(screen.queryByLabelText('Fixture pitch')).toBeNull()
  expect(onUnavailable).toHaveBeenCalledOnce()
})
