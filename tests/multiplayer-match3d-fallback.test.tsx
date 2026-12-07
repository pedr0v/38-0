// @vitest-environment jsdom
import './dom-setup'
import { act, cleanup, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { MultiplayerBroadcast } from '../src/components/MultiplayerBroadcast'
import { broadcastProps } from './fixtures/multiplayer-3d/fixture'

vi.mock('../src/match3d/flag', () => ({ MATCH_3D_ENABLED: true }))
vi.mock('../src/match3d/support', () => ({ isWebGLAvailable: () => true }))
vi.mock('../src/components/MatchPitch3D', () => { throw new Error('Synthetic scene import failure') })

afterEach(() => { cleanup(); vi.restoreAllMocks() })

it('leaves the radio and its score visible when the shared 3D scene import fails', async () => {
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
  render(<MultiplayerBroadcast {...broadcastProps} />)
  await act(async () => vi.dynamicImportSettled())
  expect(warn).toHaveBeenCalledWith(expect.stringContaining('Continuing on radio'), expect.any(Error))
  expect(screen.getByText('1 × 1')).toBeTruthy()
  expect(document.querySelector('.match-pitch-viewer')).toBeNull()
})
