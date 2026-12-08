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

afterEach(() => { cleanup(); vi.restoreAllMocks() })

it('leaves the radio and its score visible when the shared 3D scene import fails', async () => {
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
  render(<MultiplayerBroadcast {...broadcastProps} />)
  const button = screen.getByRole('button', { name: '3D' })
  await act(async () => vi.dynamicImportSettled())
  expect(warn).not.toHaveBeenCalled()
  fireEvent.click(button)
  expect(await screen.findByText('3D unavailable. Continuing on radio.')).toBeTruthy()
  await waitFor(() => expect(analytics.fallback).toHaveBeenCalledExactlyOnceWith('match_3d_fallback', { mode: 'multiplayer', reason: 'scene-load' }))
  expect(warn).toHaveBeenCalledWith(expect.stringContaining('Continuing on radio'), expect.any(Error))
  expect(screen.getByText('1 × 1')).toBeTruthy()
  expect(document.querySelector('.match-pitch-viewer')).toBeNull()
})
